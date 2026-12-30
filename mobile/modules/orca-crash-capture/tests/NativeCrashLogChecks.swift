import Foundation

@main struct NativeCrashLogChecks {
  static func main() throws {
    func parse(_ stacks: [[String: Any]]) throws -> (frames: String, selection: String, truncated: Bool) {
      NativeCrashLog.crashedThreadFrames(
        callStackTree: try JSONSerialization.data(withJSONObject: ["callStacks": stacks]))
    }

    let first = ["callStackRootFrames": [["binaryName": "First", "offsetIntoBinaryTextSegment": 16]]]
    let fallback = try parse([first])
    precondition(fallback.selection == "fallback" && fallback.frames == "at First 0x10 ")
    var frame: [String: Any] = ["binaryName": "Selected"]
    for _ in 1...40 {
      frame = ["binaryName": "Selected", "subFrames": [frame]]
    }
    let selected = try parse([first, ["threadAttributed": true, "callStackRootFrames": [frame]]])
    precondition(selected.selection == "attributed" && selected.truncated)
    precondition(selected.frames.split(separator: "\n").count == 40 && selected.frames.hasPrefix("at Selected"))
    let empty = try parse([])
    precondition(empty.selection == "unavailable" && empty.frames.isEmpty && !empty.truncated)
  }
}
