package expo.modules.orcatailscale

import android.content.Context
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import org.json.JSONArray
import java.io.File

internal class TailnetSettings(private val context: Context) {
  private val modeFile get() = File(context.noBackupFilesDir, "OrcaTailnet.mode")
  private val routesFile get() = File(context.noBackupFilesDir, "OrcaTailnet.routes")
  private val forgetMarker get() = File(context.noBackupFilesDir, "OrcaTailnet.forget")

  private fun legacySettings() = context.getSharedPreferences("orca.tailnet", Context.MODE_PRIVATE).also {
    // SharedPreferences returns an empty map for corrupt XML. Keep the old file read-only.
    val xml = File(context.dataDir, "shared_prefs/orca.tailnet.xml")
    check(it.all.isNotEmpty() || (!xml.present() && !File(xml.path + ".bak").present()))
  }

  fun mode(): String = when {
    forgetMarker.present() -> "forgetting"
    modeFile.present() -> modeFile.readText()
    else -> legacySettings().getString("mode", null) ?: "ask"
  }

  fun markForRemoval() {
    forgetMarker.createNewFile()
  }

  fun saveMode(mode: String) = modeFile.replaceWith(mode)

  fun systemRoutes(): List<String> {
    if (!routesFile.present()) {
      return legacySettings().getStringSet("systemRoutes", null).orEmpty().toList()
    }
    val text = routesFile.readText()
    val routes = JSONArray(text)
    // JSONArray accepts trailing garbage. Only accept the compact array of base64url keys we write.
    check(routes.toString() == text)
    return List(routes.length()) { routes.get(it) as String }
  }

  fun saveSystemRoutes(peers: List<String>) = routesFile.replaceWith(JSONArray(peers).toString())

  private fun File.present(): Boolean = try {
    Os.stat(path)
    true
  } catch (error: ErrnoException) {
    if (error.errno != OsConstants.ENOENT) throw error
    false
  }

  private fun File.replaceWith(value: String) {
    val pending = File.createTempFile(name, ".tmp", parentFile)
    try {
      pending.outputStream().use {
        it.write(value.toByteArray())
        it.fd.sync()
      }
      Os.rename(pending.path, path)
    } finally {
      pending.delete()
    }
  }
}
