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

  override fun definition() = ModuleDefinition {
    Name("OrcaTailscale")

    Function("mode") {
      if (forgetMarker.exists()) "forgetting" else preferences.getString("mode", "ask")
    }
    Function("setMode") { mode: String ->
      if (mode == "forgetting") forgetMarker.createNewFile()
      // Stop commits the pause on the async worker before reporting success.
      if (mode != "paused") preferences.edit().putString("mode", mode).apply()
    }
    Function("route") { endpoint: String ->
      Tailnet.invoke("route", endpoint)
    }
    AsyncFunction("update") { action: String ->
      val saved = action != "stop" || preferences.edit().putString("mode", "paused").commit()
      val result = Tailnet.invoke(action, File(context.noBackupFilesDir, "OrcaTailnet").absolutePath)
      check(saved) { "Could not save the Tailscale disconnect preference" }
      result
    }
  }
}
