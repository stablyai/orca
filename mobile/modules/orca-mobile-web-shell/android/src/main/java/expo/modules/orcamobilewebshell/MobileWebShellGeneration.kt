package expo.modules.orcamobilewebshell

import java.io.File
import org.json.JSONArray
import org.json.JSONObject

private const val MOBILE_WEB_SHELL_MANIFEST_NAME = "manifest.json"
private const val MOBILE_WEB_SHELL_MANIFEST_CONTENT_TYPE = "application/json"
private const val MOBILE_WEB_SHELL_SCHEMA_VERSION = 1
private const val MOBILE_WEB_SHELL_ENTRYPOINT = "index.html"
private const val MOBILE_WEB_SHELL_MAX_ASSETS = 1024
private const val MOBILE_WEB_SHELL_MAX_ASSET_PATH_LENGTH = 255
private const val MOBILE_WEB_SHELL_MAX_CONTENT_TYPE_LENGTH = 128

internal data class MobileWebShellAsset(val file: File, val contentType: String)

/** Serve only a prebuilt manifest path map, never request-time path joins. TypeScript verifies bytes before activation; native uses an app-owned directory. */
internal class MobileWebShellGeneration private constructor(
  val entries: Map<String, MobileWebShellAsset>,
  val pageVersion: Int
) {
  companion object {
    fun load(directoryPath: String): MobileWebShellGeneration? {
      if (!directoryPath.startsWith("/")) return null
      val directory = File(directoryPath)
      val manifest = runCatching {
        File(directory, MOBILE_WEB_SHELL_MANIFEST_NAME).readText(Charsets.UTF_8)
      }.getOrNull() ?: return null
      return make(manifest, directory)
    }

    fun make(manifestJson: String, directory: File): MobileWebShellGeneration? {
      val root = runCatching { JSONObject(manifestJson) }.getOrNull() ?: return null
      // opt, not optInt: optInt coerces the string "1" to 1, and the contract pins a number.
      if (root.opt("schemaVersion") != MOBILE_WEB_SHELL_SCHEMA_VERSION) return null
      if (root.opt("entrypoint") != MOBILE_WEB_SHELL_ENTRYPOINT) return null
      val assets = root.opt("assets")
      if (assets !is JSONArray) return null
      if (assets.length() == 0) return null
      // The app's own screens list the files only they load apart from the rest.
      val appAssets = root.optJSONObject("app")?.optJSONArray("assets") ?: JSONArray()
      if (assets.length() + appAssets.length() > MOBILE_WEB_SHELL_MAX_ASSETS) return null

      val entries = mutableMapOf<String, MobileWebShellAsset>()
      for (index in 0 until assets.length() + appAssets.length()) {
        val asset =
          if (index < assets.length()) assets.opt(index) else appAssets.opt(index - assets.length())
        if (asset !is JSONObject) return null
        val path = asset.opt("path")
        val contentType = asset.opt("contentType")
        if (path !is String || !isServableAssetPath(path)) return null
        if (contentType !is String || !isServableContentType(contentType)) return null
        entries["/$path"] = MobileWebShellAsset(File(directory, path), contentType)
      }
      // Remove the entrypoint alias: only / may serve document bytes with the CSP header.
      val document = entries.remove("/$MOBILE_WEB_SHELL_ENTRYPOINT") ?: return null
      entries["/"] = document
      // Bootstrap reads the last-written manifest, which is excluded from the content hash/assets.
      entries["/$MOBILE_WEB_SHELL_MANIFEST_NAME"] = MobileWebShellAsset(
        File(directory, MOBILE_WEB_SHELL_MANIFEST_NAME),
        MOBILE_WEB_SHELL_MANIFEST_CONTENT_TYPE
      )
      return MobileWebShellGeneration(entries, root.opt("pageVersion") as? Int ?: 0)
    }

    /** Revalidate the schema across the TypeScript/native file boundary. */
    fun isServableAssetPath(path: String): Boolean {
      if (path.isEmpty() || path.toByteArray(Charsets.UTF_8).size > MOBILE_WEB_SHELL_MAX_ASSET_PATH_LENGTH) {
        return false
      }
      return path.split('/').all { segment ->
        segment.isNotEmpty() &&
          segment != "." &&
          segment != ".." &&
          segment.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '.' || it == '_' || it == '-' }
      }
    }

    /** Accept one lowercase MIME type and optional charset to prevent header/parameter injection. */
    fun isServableContentType(contentType: String): Boolean {
      if (contentType.isEmpty() ||
        contentType.toByteArray(Charsets.UTF_8).size > MOBILE_WEB_SHELL_MAX_CONTENT_TYPE_LENGTH
      ) {
        return false
      }
      var type = contentType
      val separator = contentType.indexOf("; charset=")
      if (separator >= 0) {
        val charset = contentType.substring(separator + "; charset=".length)
        if (charset.isEmpty()) return false
        if (!charset.all { it in 'a'..'z' || it in '0'..'9' || it == '-' }) return false
        type = contentType.substring(0, separator)
      }
      val halves = type.split('/')
      if (halves.size != 2) return false
      return halves.all(::isMimeToken)
    }

    private fun isMimeToken(token: String): Boolean {
      val first = token.firstOrNull() ?: return false
      if (!(first in 'a'..'z' || first in '0'..'9')) return false
      return token.all { it in 'a'..'z' || it in '0'..'9' || it == '.' || it == '+' || it == '-' }
    }
  }
}

/** `WebResourceResponse` takes the mime type and the encoding separately. */
internal fun splitMobileWebShellContentType(contentType: String): Pair<String, String?> {
  val separator = contentType.indexOf("; charset=")
  if (separator < 0) return contentType to null
  return contentType.substring(0, separator) to
    contentType.substring(separator + "; charset=".length)
}
