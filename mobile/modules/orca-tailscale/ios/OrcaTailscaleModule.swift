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

private func storedData(_ name: String) throws -> Data? {
  let file = try storageURL(name)
  do {
    return try Data(contentsOf: file)
  } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
    return nil
  }
}

private func storedMode() throws -> String {
  if try storedData("OrcaTailnet.forget") != nil { return "forgetting" }
  if let data = try storedData("OrcaTailnet.mode") {
    return String(decoding: data, as: UTF8.self)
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

    Function("mode") { () throws -> String in
      try storedMode()
    }
    Function("setMode") { (mode: String) throws in
      if mode == "forgetting" {
        let marker = try storageURL("OrcaTailnet.forget")
        if !FileManager.default.fileExists(atPath: marker.path) {
          try Data().write(to: marker, options: .atomic)
        }
      } else if mode != "paused" {
        try saveMode(mode)
      }
    }
    Function("systemRoutes") { () throws -> [String] in
      guard let data = try storedData("OrcaTailnet.routes") else { return [] }
      return try JSONDecoder().decode([String].self, from: data)
    }
    AsyncFunction("setSystemRoutes") { (peers: [String]) throws in
      try JSONEncoder().encode(peers).write(to: storageURL("OrcaTailnet.routes"), options: .atomic)
    }
    Function("route") { (endpoint: String) in
      invoke("route", endpoint)
    }
    AsyncFunction("update") { (action: String) throws -> String in
      if action == "stop" {
        try saveMode("paused")
        return invoke("stop", "")
      }
      if action == "forget" {
        do {
          try saveMode("forgetting")
          return invoke("forget", try storageURL("OrcaTailnet").path)
        } catch {
          // The durable removal marker blocks reuse even if cleanup must wait.
          _ = invoke("stop", "")
          throw error
        }
      }
      return invoke(action, try stateDirectory())
    }
  }
}
