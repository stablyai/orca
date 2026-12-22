package expo.modules.orcamobilewebshell

import android.util.Base64
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.ByteArrayInputStream
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

internal class MobileWebShellDocPreview {
  private class Pending(val grantId: String, val shellOrigin: String, val cancel: () -> Unit) {
    val ready = CountDownLatch(1)
    @Volatile var response: WebResourceResponse? = null
  }

  private var shellOrigin: String? = null
  private var activeGrant: String? = null
  private var activeEntryPath: String? = null
  private val pending = mutableMapOf<String, Pending>()

  @Synchronized
  fun reset(origin: String? = null) {
    shellOrigin = origin
    activeGrant = null
    activeEntryPath = null
    pending.values.forEach {
      it.cancel()
      it.ready.countDown()
    }
    pending.clear()
  }

  @Synchronized
  fun open(grantId: String, entry: String): String? {
    val url = "https://$grantId$DOC_PREVIEW_HOST_SUFFIX/$entry"
    val target = docPreviewTarget(url, "GET")
    if (shellOrigin == null || activeGrant != null || '?' in entry || '#' in entry ||
      target == null || target.grantId != grantId) return null
    activeGrant = grantId
    activeEntryPath = target.path
    return url
  }

  @Synchronized
  fun close(grantId: String) {
    if (activeGrant == grantId) closeActiveGrant()
  }

  @Synchronized
  fun closeActiveGrant() = reset(shellOrigin)

  @Synchronized
  fun hasGrant(): Boolean = activeGrant != null

  @Synchronized
  fun allowsNavigation(url: String, method: String, isMainFrame: Boolean): Boolean {
    if (isMainFrame) return false
    val grant = activeGrant ?: return false
    val target = docPreviewTarget(url, method) ?: return false
    return grant == target.grantId && activeEntryPath == target.path
  }

  fun serve(
    request: WebResourceRequest,
    emit: (Map<String, Any>, () -> Boolean) -> Unit
  ): WebResourceResponse? {
    if (request.isForMainFrame) return null
    val target = docPreviewTarget(request.url.toString(), request.method) ?: return null
    val id = UUID.randomUUID().toString()
    val entry = synchronized(this) {
      val origin = shellOrigin ?: return null
      if (activeGrant != target.grantId || pending.size >= 16) return null
      if (docPreviewIsDocumentRequest(request.requestHeaders) && target.path != activeEntryPath) {
        return null
      }
      Pending(target.grantId, origin) {
        emit(mapOf("requestId" to id, "cancelled" to true)) { true }
      }.also { pending[id] = it }
    }
    val payload = mutableMapOf<String, Any>(
      "requestId" to id, "grantId" to target.grantId, "relativePath" to target.path,
      "method" to request.method
    )
    request.requestHeaders.entries.firstOrNull { it.key.equals("Range", ignoreCase = true) }
      ?.let { payload["range"] = it.value.take(128) }
    emit(payload) { synchronized(this) { pending[id] === entry } }
    return try {
      if (entry.ready.await(30, TimeUnit.SECONDS)) {
        synchronized(this) { entry.response.takeIf { activeGrant == entry.grantId } }
      } else null
    } catch (_: InterruptedException) {
      Thread.currentThread().interrupt()
      null
    } finally {
      synchronized(this) {
        if (pending.remove(id) === entry && entry.response == null) entry.cancel()
      }
    }
  }

  fun reply(id: String, status: Int, type: String, count: Double, range: String?, body: String) {
    val entry = synchronized(this) { pending[id] } ?: return
    val reason = when (status) {
      200 -> "OK"
      206 -> "Partial Content"
      404 -> "Not Found"
      416 -> "Range Not Satisfiable"
      else -> return
    }
    if (!count.isFinite() || count < 0 || count > Long.MAX_VALUE.toDouble()) return
    val bytes = runCatching { Base64.decode(body, Base64.NO_WRAP) }.getOrNull() ?: return
    val headers = docPreviewHeaders(entry.shellOrigin, entry.grantId).toMutableMap()
    headers["Content-Length"] = count.toLong().toString()
    if (range != null) headers["Content-Range"] = range
    if (type.startsWith("audio/") || type.startsWith("video/") || range != null) {
      headers["Accept-Ranges"] = "bytes"
    }
    val (mimeType, charset) = splitMobileWebShellContentType(type)
    synchronized(this) {
      if (pending[id] !== entry || entry.response != null) return
      val bodyStream = object : ByteArrayInputStream(bytes) {
        override fun read(): Int = synchronized(this@MobileWebShellDocPreview) {
          if (activeGrant == entry.grantId) super.read() else -1
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int =
          synchronized(this@MobileWebShellDocPreview) {
            if (activeGrant == entry.grantId) super.read(buffer, offset, length) else -1
          }
      }
      entry.response = WebResourceResponse(mimeType, charset, status, reason, headers, bodyStream)
      entry.ready.countDown()
    }
  }
}
