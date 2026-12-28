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
  private val settings by lazy { TailnetSettings(context.applicationContext) }
  private val forgetMarker get() = File(context.noBackupFilesDir, "OrcaTailnet.forget")

  override fun definition() = ModuleDefinition {
    Name("OrcaTailscale")

    Function("mode") {
      if (forgetMarker.exists()) "forgetting" else settings.mode()
    }
    Function("setMode") { mode: String ->
      if (mode == "forgetting") {
        forgetMarker.createNewFile()
      } else if (mode != "paused") {
        settings.saveMode(mode)
      }
    }
    Function("systemRoutes") {
      settings.systemRoutes()
    }
    AsyncFunction("setSystemRoutes") { peers: List<String> ->
      settings.saveSystemRoutes(peers)
    }
    Function("route") { endpoint: String ->
      Tailnet.invoke("route", endpoint)
    }
    AsyncFunction("update") { action: String ->
      if (action == "stop" || action == "forget") {
        val mode = if (action == "stop") "paused" else "forgetting"
        try {
          settings.saveMode(mode)
        } catch (error: Exception) {
          // Forget already has a durable marker, so stop even if cleanup must wait.
          if (action == "forget") Tailnet.invoke("stop", "")
          throw error
        }
      }
      val path = if (action == "stop") "" else File(context.noBackupFilesDir, "OrcaTailnet").absolutePath
      Tailnet.invoke(action, path)
    }
  }
}
