import ExpoModulesCore
import Foundation

private let modeKey = "orca.tailnet.mode"

private func storageURL(_ name: String) throws -> URL {
  try FileManager.default.url(
    for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
  ).appendingPathComponent(name)
}

private func invoke(_ action: String, _ value: String) -> String {
  let result = OrcaTailnet(action, value)
  defer { free(result) }
  return String(cString: result)
}

private func stateDirectory() throws -> String {
  let files = FileManager.default
  var dir = try storageURL("OrcaTailnet")
  try files.createDirectory(
    at: dir, withIntermediateDirectories: true,
    attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
  )
  var values = URLResourceValues()
  values.isExcludedFromBackup = true
  try dir.setResourceValues(values)
  return dir.path
}

public class OrcaTailscaleModule: Module {
  public func definition() -> ModuleDefinition {
    Name("OrcaTailscale")

    Function("mode") {
      if let marker = try? storageURL("OrcaTailnet.forget"),
         FileManager.default.fileExists(atPath: marker.path) { return "forgetting" }
      return UserDefaults.standard.string(forKey: modeKey) ?? "ask"
    }
    Function("setMode") { (mode: String) throws in
      if mode == "forgetting" {
        try Data().write(to: storageURL("OrcaTailnet.forget"), options: .atomic)
      }
      UserDefaults.standard.set(mode, forKey: modeKey)
    }
    Function("route") { (endpoint: String) in
      invoke("route", endpoint)
    }
    AsyncFunction("update") { (action: String) throws -> String in
      invoke(action, try stateDirectory())
    }
  }
}
