import ExpoModulesCore

public class OrcaCrashCaptureModule: Module {
  public func definition() -> ModuleDefinition {
    Name("OrcaCrashCapture")

    Function("takeNativeCrashes") { () -> String in
      NativeCrashLog.take()
    }

    // Off the JS call, so it ends the process as a native crash and not as a JS error.
    Function("crashForTest") {
      DispatchQueue.main.async {
        fatalError("Orca crash test: native")
      }
    }
  }
}
