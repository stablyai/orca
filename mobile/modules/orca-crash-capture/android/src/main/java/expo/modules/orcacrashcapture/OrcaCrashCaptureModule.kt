package expo.modules.orcacrashcapture

import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class OrcaCrashCaptureModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("OrcaCrashCapture")

    Function("takeNativeCrashes") {
      val context = appContext.reactContext ?: return@Function "[]"
      NativeCrashLog.take(context.applicationContext)
    }

    // On the main thread, so no JS call frame turns it into a JS error.
    Function("crashForTest") {
      Handler(Looper.getMainLooper()).post { throw IllegalStateException("Orca crash test: native ${System.nanoTime() % 10000}") }
    }
  }
}
