package expo.modules.orcatailscale

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

private object Tailnet {
  init {
    System.loadLibrary("orcatailnet")
  }

  external fun invoke(action: String, value: String): String
}

class OrcaTailscaleModule : Module() {
  private val context get() = requireNotNull(appContext.reactContext)
  private val preferences get() = context.getSharedPreferences("orca.tailnet", 0)
  private val forgetMarker get() = File(context.noBackupFilesDir, "OrcaTailnet.forget")

  private fun commitMode(mode: String): Boolean {
    val prefs = preferences
    val previous = prefs.getString("mode", null)
    if (prefs.edit().putString("mode", mode).commit()) return true
    // A failed commit still changes the in-memory preferences seen by later writes.
    prefs.edit().putString("mode", previous).apply()
    return false
  }

  override fun definition() = ModuleDefinition {
    Name("OrcaTailscale")

    Function("mode") {
      if (forgetMarker.exists()) "forgetting" else preferences.getString("mode", "ask")
    }
    Function("setMode") { mode: String ->
      if (mode == "forgetting") {
        forgetMarker.createNewFile()
      } else if (mode != "paused") {
        check(commitMode(mode)) { "Could not save the Tailscale mode preference" }
      }
    }
    Function("systemRoutes") {
      preferences.getStringSet("systemRoutes", emptySet()).orEmpty().toList()
    }
    AsyncFunction("setSystemRoutes") { peers: List<String> ->
      val previous = preferences.getStringSet("systemRoutes", null)
      if (!preferences.edit().putStringSet("systemRoutes", peers.toSet()).commit()) {
        preferences.edit().putStringSet("systemRoutes", previous).apply()
        error("Could not save the Tailscale route preference")
      }
    }
    Function("route") { endpoint: String ->
      Tailnet.invoke("route", endpoint)
    }
    AsyncFunction("update") { action: String ->
      if (action == "stop" || action == "forget") {
        val mode = if (action == "stop") "paused" else "forgetting"
        if (!commitMode(mode)) {
          // Forget already has a durable marker, so stop even if cleanup must wait.
          if (action == "forget") Tailnet.invoke("stop", "")
          error("Could not save the Tailscale disconnect preference")
        }
      }
      val path = if (action == "stop") "" else File(context.noBackupFilesDir, "OrcaTailnet").absolutePath
      Tailnet.invoke(action, path)
    }
  }
}
