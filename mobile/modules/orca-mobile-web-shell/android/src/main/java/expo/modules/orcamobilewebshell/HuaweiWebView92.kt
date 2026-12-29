package expo.modules.orcamobilewebshell

import android.content.res.AssetManager
import java.security.MessageDigest
import org.json.JSONObject

internal const val HUAWEI_92_POLYFILLS_PATH = "/orca-huawei-92-polyfills.js"
private const val PACK = "orca-huawei-92"

/** Each document owns its bundle match. Other hosts and spare documents cannot change it. */
internal class HuaweiWebView92 private constructor(
  private val assets: AssetManager,
  private val scripts: Map<String, Script>
) {
  private data class Script(val digest: String, val replace: Boolean)

  companion object {
    fun isBundled(assets: AssetManager): Boolean = runCatching {
      assets.open("$PACK/index.json").close()
    }.isSuccess

    fun open(assets: AssetManager, buildId: String?): HuaweiWebView92? = runCatching {
      val index = assets.open("$PACK/index.json").bufferedReader().use { JSONObject(it.readText()) }
      if (buildId.isNullOrBlank() || index.getString("buildId") != buildId) return null
      val scripts = index.getJSONObject("scripts")
      HuaweiWebView92(assets, scripts.keys().asSequence().associate { path ->
        val item = scripts.getJSONObject(path)
        "/$path" to Script(item.getString("digest"), item.getBoolean("replace"))
      })
    }.getOrNull()
  }

  fun polyfills(): ByteArray? = runCatching {
    assets.open("$PACK/compat.js").use { it.readBytes() }
  }.getOrNull()

  fun script(path: String, original: ByteArray): ByteArray? {
    val entry = scripts[path] ?: return null
    val digest = MessageDigest.getInstance("SHA-256").digest(original).joinToString("") { "%02x".format(it) }
    if (entry.digest != digest) return null
    if (!entry.replace) return original
    return runCatching { assets.open("$PACK/$digest.js").use { it.readBytes() } }.getOrNull()
  }
}
