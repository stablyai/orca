package expo.modules.orcamobilewebshell

import java.io.IOException
import java.io.InputStream
import java.util.UUID

internal const val MOBILE_WEB_SHELL_SCREENCAST_PATH_PREFIX = "/screencast-frame/"

private val screencastTokenPattern =
  Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")

internal fun mobileWebShellScreencastToken(
  path: String,
  encodedAuthority: String?,
  originHost: String
): String? =
  if (path.startsWith(MOBILE_WEB_SHELL_SCREENCAST_PATH_PREFIX) &&
    encodedAuthority?.all { it.code < 128 } == true &&
    originHost.equals(encodedAuthority, ignoreCase = true)) {
    path.removePrefix(MOBILE_WEB_SHELL_SCREENCAST_PATH_PREFIX).takeIf(screencastTokenPattern::matches)
  } else null

internal class MobileWebShellScreencastFrames {
  companion object {
    val shared = MobileWebShellScreencastFrames()
    const val MAX_FRAME_BYTES = 8 * 1024 * 1024
    private const val MAX_RETAINED_FRAMES = 8
    private const val MAX_RETAINED_BYTES = 24 * 1024 * 1024
  }

  data class Image(val contentType: String, val byteCount: Int, val body: InputStream)

  private data class Entry(
    val owner: UUID,
    val stream: String,
    val seq: Long,
    val token: String,
    val contentType: String,
    val byteCount: Int,
    var bytes: ByteArray?
  )

  private val owners = mutableMapOf<String, UUID>()
  private val entries = ArrayDeque<Entry>()
  private var byteCount = 0

  @Synchronized
  fun activate(session: String, owner: UUID) {
    if (!isMobileWebShellSessionId(session)) return
    val previous = owners.put(session, owner)
    if (previous != null && previous != owner) remove { it.owner == previous }
  }

  @Synchronized
  fun retire(owner: UUID) {
    owners.values.removeAll { it == owner }
    remove { it.owner == owner }
  }

  @Synchronized
  fun clear(session: String, stream: String) {
    val owner = owners[session] ?: return
    remove { it.owner == owner && it.stream == stream }
  }

  @Synchronized
  fun store(
    session: String, stream: String, seq: Long, format: String, count: Int,
    copyBytes: () -> ByteArray
  ): String? {
    if (count !in 1..MAX_FRAME_BYTES || (format != "jpeg" && format != "png")) return null
    val owner = owners[session] ?: return null
    entries.firstOrNull { it.owner == owner && it.stream == stream && it.seq == seq }?.let {
      return it.token
    }
    while (entries.size >= MAX_RETAINED_FRAMES || byteCount + count > MAX_RETAINED_BYTES) {
      release(entries.removeFirst())
    }
    val bytes = copyBytes()
    if (bytes.size != count) return null
    val token = UUID.randomUUID().toString()
    entries.addLast(Entry(owner, stream, seq, token, "image/$format", count, bytes))
    byteCount += count
    return token
  }

  @Synchronized
  fun image(session: String, owner: UUID, token: String): Image? {
    if (owners[session] != owner) return null
    val entry = entries.firstOrNull { it.owner == owner && it.token == token } ?: return null
    return Image(entry.contentType, entry.byteCount, FrameBody(entry))
  }

  // Chromium can retain a response stream after eviction. Only the ring owns its bytes.
  private inner class FrameBody(private val entry: Entry) : InputStream() {
    private var position = 0

    override fun available(): Int = synchronized(this@MobileWebShellScreencastFrames) {
      if (entry.bytes == null) 0 else entry.byteCount - position
    }

    override fun read(): Int = synchronized(this@MobileWebShellScreencastFrames) {
      if (position == entry.byteCount) return -1
      val bytes = entry.bytes ?: throw IOException("Screencast frame expired")
      bytes[position++].toInt() and 0xff
    }

    override fun read(target: ByteArray, offset: Int, length: Int): Int =
      synchronized(this@MobileWebShellScreencastFrames) {
        if (offset < 0 || length < 0 || offset > target.size - length) {
          throw IndexOutOfBoundsException()
        }
        if (length == 0) return 0
        if (position == entry.byteCount) return -1
        val bytes = entry.bytes ?: throw IOException("Screencast frame expired")
        val count = minOf(length, bytes.size - position)
        bytes.copyInto(target, offset, position, position + count)
        position += count
        count
      }
  }

  private fun release(entry: Entry) {
    byteCount -= entry.byteCount
    entry.bytes = null
  }

  private fun remove(predicate: (Entry) -> Boolean) {
    entries.removeAll {
      if (!predicate(it)) return@removeAll false
      release(it)
      true
    }
  }
}
