import ExpoModulesCore
import Foundation

private func storageURL(_ name: String) throws -> URL {
  try FileManager.default.url(
    for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true
  ).appendingPathComponent(name)
}

private func saveMode(_ mode: String) throws {
  try Data(mode.utf8).write(to: storageURL("OrcaTailnet.mode"), options: .atomic)
}

private func storedMode() -> String {
  guard let marker = try? storageURL("OrcaTailnet.forget"),
        let file = try? storageURL("OrcaTailnet.mode") else { return "paused" }
  if FileManager.default.fileExists(atPath: marker.path) { return "forgetting" }
  if FileManager.default.fileExists(atPath: file.path) {
    return (try? String(contentsOf: file, encoding: .utf8)) ?? "paused"
  }
  return UserDefaults.standard.string(forKey: "orca.tailnet.mode") ?? "ask"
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
      storedMode()
    }
    Function("setMode") { (mode: String) throws in
      if mode == "forgetting" {
        try Data().write(to: storageURL("OrcaTailnet.forget"), options: .atomic)
      }
      if mode != "paused" { try saveMode(mode) }
    }
    Function("systemRoutes") { () -> [String] in
      guard let data = try? Data(contentsOf: storageURL("OrcaTailnet.routes")) else { return [] }
      return (try? JSONDecoder().decode([String].self, from: data)) ?? []
    }
    AsyncFunction("setSystemRoutes") { (peers: [String]) throws in
      try JSONEncoder().encode(peers).write(to: storageURL("OrcaTailnet.routes"), options: .atomic)
    }
    Function("route") { (endpoint: String) in
      invoke("route", endpoint)
    }
    AsyncFunction("update") { (action: String) throws -> String in
      let result = invoke(action, try stateDirectory())
      if action == "stop" { try saveMode("paused") }
      return result
    }
  }
}
