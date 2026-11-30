package expo.modules.orcamobilewebshell

import java.io.IOException
import java.util.UUID
import java.util.concurrent.Executors

// Compile with MobileWebShellOrigin.kt and MobileWebShellScreencastFrames.kt using kotlinc.
fun main() {
  val frames = MobileWebShellScreencastFrames()
  val session = "frame-session"
  val owner = UUID.randomUUID()
  val replacement = UUID.randomUUID()
  val large = ByteArray(8 * 1024 * 1024) { 19 }
  frames.activate(session, owner)
  check(frames.store(session, "a", 0, "png", large.size + 1) { error("oversize copied") } == null)
  val tokens = List(4) { seq -> frames.store(session, "a", seq.toLong(), "png", large.size) { large }!! }
  check(frames.image(session, owner, tokens.first()) == null)
  val image = frames.image(session, owner, tokens.last())!!
  check(image.body.read() == 19 && image.byteCount == large.size && image.contentType == "image/png")
  check(frames.image("other", owner, tokens.last()) == null)
  check(frames.image(session, replacement, tokens.last()) == null)

  val host = mobileWebShellOriginHost(session)!!
  val path = "/screencast-frame/${tokens.last()}"
  val valid = MobileWebShellRequestParts("GET", false, "https", host, -1, null, null, null, path, 100)
  fun resolve(parts: MobileWebShellRequestParts, authority: String = host): String? =
    resolveMobileWebShellRequestPath(parts, host)?.let {
      mobileWebShellScreencastToken(it, authority, host)
    }
  check(resolve(valid) == tokens.last())
  check(resolve(valid, "$host:") == null)
  check(resolve(valid, host.replace("invalid", "İnvalid")) == null)
  check(resolve(valid, "%${host.first().code.toString(16)}${host.drop(1)}") == null)
  for (bad in listOf(
    valid.copy(method = "POST"), valid.copy(hasRangeHeader = true),
    valid.copy(host = mobileWebShellOriginHost("other")), valid.copy(port = 7),
    valid.copy(userInfo = "user"), valid.copy(query = ""), valid.copy(fragment = ""),
    valid.copy(encodedPath = "$path/x"), valid.copy(encodedPath = "$path%2F"),
    valid.copy(encodedPath = path.uppercase())
  )) {
    check(resolve(bad) == null)
  }

  frames.clear(session, "a")
  check(runCatching { image.body.read() }.exceptionOrNull() is IOException)
  check(frames.image(session, owner, tokens.last()) == null)
  val executor = Executors.newFixedThreadPool(8)
  val received = try {
    (0 until 48).map { seq ->
      executor.submit<String> {
        val token = frames.store(session, "b", seq.toLong(), "jpeg", 1) { byteArrayOf(seq.toByte()) }!!
        frames.image(session, owner, token)?.let {
          val result = runCatching { it.body.read() }
          check(result.getOrNull() == seq || result.exceptionOrNull() is IOException)
        }
        token
      }
    }.map { it.get() }
  } finally {
    executor.shutdownNow()
  }
  check(received.count { frames.image(session, owner, it) != null } == 8)
  frames.retire(owner)
  check(frames.store(session, "b", 0, "jpeg", 1) { error("retired frame copied") } == null)
  frames.activate(session, replacement)
  check(received.none { frames.image(session, owner, it) != null || frames.image(session, replacement, it) != null })
  println("mobile web shell screencast checks OK")
}
