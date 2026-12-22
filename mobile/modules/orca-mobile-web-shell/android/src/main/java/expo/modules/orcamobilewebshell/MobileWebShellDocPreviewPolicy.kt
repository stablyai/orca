package expo.modules.orcamobilewebshell

import java.net.URI
import java.net.URLDecoder
import java.nio.ByteBuffer

internal const val DOC_PREVIEW_HOST_SUFFIX = ".orca-mobile-preview.invalid"
internal const val DOC_PREVIEW_ORIGIN_RULE = "https://*.orca-mobile-preview.invalid"

internal fun isDocPreviewGrantId(value: String): Boolean =
  value.length == 32 && value.all { it in '0'..'9' || it in 'a'..'f' }

internal data class DocPreviewTarget(val grantId: String, val path: String)

internal fun docPreviewTarget(url: String, method: String): DocPreviewTarget? {
  if (url.length > MOBILE_WEB_SHELL_MAX_URL_LENGTH || (method != "GET" && method != "HEAD")) return null
  val uri = runCatching { URI(url) }.getOrNull() ?: return null
  val host = uri.host ?: return null
  if (uri.scheme != "https" || uri.rawAuthority != host || !host.endsWith(DOC_PREVIEW_HOST_SUFFIX)) return null
  val grantId = host.removeSuffix(DOC_PREVIEW_HOST_SUFFIX)
  if (!isDocPreviewGrantId(grantId)) return null
  val raw = URI(uri.toASCIIString()).rawPath ?: return null
  if (!raw.startsWith('/')) return null
  val segments = raw.drop(1).split('/').map { segment ->
    val value = runCatching {
      val bytes = URLDecoder.decode(segment.replace("+", "%2B"), "ISO-8859-1").toByteArray(Charsets.ISO_8859_1)
      Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString()
    }.getOrNull() ?: return null
    if (value.isEmpty() || value == "." || value == ".." ||
      value.any { it == '/' || it == '\\' || it == ':' || it.isISOControl() }) return null
    value
  }
  return DocPreviewTarget(grantId, segments.joinToString("/"))
}

/** Browsers send Sec-Fetch-Metadata on secure preview navigations; fall back to Accept when older engines omit it. */
internal fun docPreviewIsDocumentRequest(headers: Map<String, String>): Boolean {
  fun header(name: String): String? =
    headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value
  val destination = header("sec-fetch-dest")?.substringBefore(',')?.trim()?.lowercase()
  if (destination != null) {
    return destination == "document" || destination == "iframe" || destination == "frame"
  }
  val mode = header("sec-fetch-mode")?.substringBefore(',')?.trim()?.lowercase()
  if (mode != null) return mode == "navigate"
  return header("accept")?.contains("text/html", ignoreCase = true) == true
}

internal fun docPreviewHeaders(shellOrigin: String, grantId: String): Map<String, String> {
  val origin = "https://$grantId$DOC_PREVIEW_HOST_SUFFIX"
  return mapOf(
    "Content-Security-Policy" to listOf(
      "sandbox allow-scripts",
      "default-src 'none'",
      "script-src $origin 'unsafe-inline'",
      "style-src $origin 'unsafe-inline'",
      "img-src $origin data:",
      "font-src $origin data:",
      "connect-src $origin",
      "media-src $origin",
      "object-src 'none'",
      "frame-src 'none'",
      "child-src 'none'",
      "worker-src 'none'",
      "webrtc 'block'",
      "form-action 'none'",
      "base-uri $origin",
      "frame-ancestors $shellOrigin"
    ).joinToString("; "),
    "Cache-Control" to "no-store",
    "Referrer-Policy" to "no-referrer",
    "X-Content-Type-Options" to "nosniff",
    "X-DNS-Prefetch-Control" to "off",
    "Access-Control-Allow-Origin" to "null"
  )
}
