import Foundation

/// Crash diagnostics waiting for JS to read them, as JSON objects in a file that outlives the process.
enum NativeCrashLog {
  static let maxFrames = 40
  private static let maxEntries = 5
  private static let lock = NSLock()

  // In Caches, which no backup or device transfer copies: an entry is not redacted until JS turns it
  // into a report.
  private static var file: URL? {
    FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
      .appendingPathComponent("orca-native-crash.json")
  }

  private static func read(_ url: URL) -> [[String: Any]] {
    guard let data = try? Data(contentsOf: url),
      let entries = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]]
    else { return [] }
    return entries
  }

  static func append(_ entry: [String: Any]) {
    lock.lock()
    defer { lock.unlock() }
    guard let file else { return }
    // The id is what JS hands back to `acknowledge` once the entry's report is saved.
    let saved = entry.merging(["ack": UUID().uuidString]) { _, id in id }
    let entries = Array((read(file) + [saved]).suffix(maxEntries))
    guard let data = try? JSONSerialization.data(withJSONObject: entries) else { return }
    try? FileManager.default.createDirectory(
      at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try? data.write(to: file, options: .atomic)
  }

  /// Every saved entry as a JSON array, oldest first. Nothing is removed until `acknowledge`.
  static func pending() -> String {
    lock.lock()
    defer { lock.unlock() }
    guard let file, let data = try? JSONSerialization.data(withJSONObject: read(file)) else {
      return "[]"
    }
    return String(data: data, encoding: .utf8) ?? "[]"
  }

  /// Forgets the entry with this id and every entry saved before it.
  static func acknowledge(_ ack: String) {
    lock.lock()
    defer { lock.unlock() }
    guard let file else { return }
    let entries = read(file)
    guard let index = entries.firstIndex(where: { $0["ack"] as? String == ack }) else { return }
    let rest = Array(entries.suffix(from: index + 1))
    if rest.isEmpty {
      try? FileManager.default.removeItem(at: file)
    } else if let data = try? JSONSerialization.data(withJSONObject: rest) {
      try? data.write(to: file, options: .atomic)
    }
  }

  // RCTFatalException embeds the error message in its name. Only return fixed system names.
  static func knownNativeException(_ name: String?) -> String? {
    [
      "NSInvalidArgumentException", "NSInternalInconsistencyException", "NSRangeException",
      "NSGenericException", "NSUnknownKeyException", "com.apple.coreaudio.avfaudio",
    ].first { $0 == name }
  }

  /// MetricKit may omit thread attribution. Preserve the first stack as a labeled fallback.
  /// Offsets are into the binary's text segment, which is what `atos` needs beside the dSYM.
  static func crashedThreadFrames(callStackTree: Data) -> (
    frames: String, selection: String, truncated: Bool
  ) {
    let unavailable = ("", "unavailable", false)
    guard let json = try? JSONSerialization.jsonObject(with: callStackTree) as? [String: Any]
    else { return unavailable }
    // A payload nests the tree under its name; the tree's own JSON does not.
    let tree = json["callStackTree"] as? [String: Any] ?? json
    guard let stacks = tree["callStacks"] as? [[String: Any]] else { return unavailable }
    let attributed = stacks.first { $0["threadAttributed"] as? Bool == true }
    let crashed = attributed ?? stacks.first
    var frames: [String] = []
    // Each frame holds its caller in subFrames; a crashed thread is one chain.
    var next = (crashed?["callStackRootFrames"] as? [[String: Any]])?.first
    while let frame = next, frames.count < maxFrames {
      let binary = frame["binaryName"] as? String ?? "unknown"
      let offset = (frame["offsetIntoBinaryTextSegment"] as? NSNumber)?.uint64Value ?? 0
      let uuid = frame["binaryUUID"] as? String ?? ""
      frames.append("at \(binary) 0x\(String(offset, radix: 16)) \(uuid)")
      next = (frame["subFrames"] as? [[String: Any]])?.first
    }
    guard !frames.isEmpty else { return unavailable }
    return (frames.joined(separator: "\n"), attributed == nil ? "fallback" : "attributed", next != nil)
  }
}
