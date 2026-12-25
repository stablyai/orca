import AppKit
import Carbon
import Foundation

struct KeyCharacters: Codable {
  let unmodified: String?
  let shifted: String?
}

struct KeyboardLayoutSnapshot: Codable {
  let inputSourceId: String?
  let layoutSourceId: String?
  let keyCharacters: [String: KeyCharacters]
}

let domKeyCodes: [(String, UInt16)] = [
  ("KeyA", 0), ("KeyS", 1), ("KeyD", 2), ("KeyF", 3), ("KeyH", 4), ("KeyG", 5),
  ("KeyZ", 6), ("KeyX", 7), ("KeyC", 8), ("KeyV", 9), ("KeyB", 11), ("KeyQ", 12),
  ("KeyW", 13), ("KeyE", 14), ("KeyR", 15), ("KeyY", 16), ("KeyT", 17),
  ("Digit1", 18), ("Digit2", 19), ("Digit3", 20), ("Digit4", 21), ("Digit6", 22),
  ("Digit5", 23), ("Equal", 24), ("Digit9", 25), ("Digit7", 26), ("Minus", 27),
  ("Digit8", 28), ("Digit0", 29), ("BracketRight", 30), ("KeyO", 31), ("KeyU", 32),
  ("BracketLeft", 33), ("KeyI", 34), ("KeyP", 35), ("KeyL", 37), ("KeyJ", 38),
  ("Quote", 39), ("KeyK", 40), ("Semicolon", 41), ("Backslash", 42), ("Comma", 43),
  ("Slash", 44), ("KeyN", 45), ("KeyM", 46), ("Period", 47), ("Space", 49),
  ("Backquote", 50), ("IntlBackslash", 10), ("IntlYen", 93), ("IntlRo", 94)
]

func inputSourceId(_ source: TISInputSource?) -> String? {
  guard let source,
        let rawId = TISGetInputSourceProperty(source, kTISPropertyInputSourceID) else {
    return nil
  }
  return Unmanaged<CFString>.fromOpaque(rawId).takeUnretainedValue() as String
}

func translatedCharacter(
  layout: UnsafePointer<UCKeyboardLayout>,
  keyCode: UInt16,
  modifiers: UInt32
) -> String? {
  var deadKeyState: UInt32 = 0
  var length = 0
  var characters = [UniChar](repeating: 0, count: 8)
  let status = UCKeyTranslate(
    layout,
    keyCode,
    UInt16(kUCKeyActionDown),
    modifiers,
    UInt32(LMGetKbdType()),
    OptionBits(kUCKeyTranslateNoDeadKeysMask),
    &deadKeyState,
    characters.count,
    &length,
    &characters
  )
  guard status == noErr, length > 0 else {
    return nil
  }
  return String(utf16CodeUnits: characters, count: length)
}

func readStableSnapshot() -> KeyboardLayoutSnapshot? {
  let currentInputSource = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue()
  let currentLayoutSource = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue()
  let capturedInputSourceId = inputSourceId(currentInputSource)
  let capturedLayoutSourceId = inputSourceId(currentLayoutSource)
  var keyCharacters: [String: KeyCharacters] = [:]

  if let currentLayoutSource,
     let rawData = TISGetInputSourceProperty(
       currentLayoutSource,
       kTISPropertyUnicodeKeyLayoutData
     ) {
    let data = Unmanaged<CFData>.fromOpaque(rawData).takeUnretainedValue()
    if let bytes = CFDataGetBytePtr(data) {
      let layout = UnsafeRawPointer(bytes).assumingMemoryBound(to: UCKeyboardLayout.self)
      for (code, keyCode) in domKeyCodes {
        keyCharacters[code] = KeyCharacters(
          unmodified: translatedCharacter(layout: layout, keyCode: keyCode, modifiers: 0),
          shifted: translatedCharacter(
            layout: layout,
            keyCode: keyCode,
            modifiers: UInt32(shiftKey >> 8)
          )
        )
      }
    }
  }

  let finalInputSource = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue()
  let finalLayoutSource = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue()
  guard capturedInputSourceId == inputSourceId(finalInputSource),
        capturedLayoutSourceId == inputSourceId(finalLayoutSource) else {
    return nil
  }
  return KeyboardLayoutSnapshot(
    inputSourceId: capturedInputSourceId,
    layoutSourceId: capturedLayoutSourceId,
    keyCharacters: keyCharacters
  )
}

// A slow or dead clipboard owner blocks its reader for up to two minutes, so Orca has the data
// delivered here first; the pasteboard server keeps it, and Orca's own read then returns at once.
enum SettleExit: Int32 {
  case ready = 0
  case replaced = 3
  case ownerTimedOut = 4
}

/// A copy landing within a quick read simply wins the race, as it does when Orca reads directly.
let quickReadSeconds = 0.25

final class PasteboardSettler {
  private let board = NSPasteboard.general
  private var delivered: [NSPasteboard.PasteboardType: Data] = [:]
  private var ownerTimedOut = false

  /// Reads what Orca's paste will read, in the same order and no more: asking makes the owner do work.
  func settle(wholeContent: Bool) -> SettleExit {
    let started = ProcessInfo.processInfo.systemUptime
    let generation = board.changeCount
    let hasText = resolveText()
    if wholeContent || !hasText {
      resolve(["public.url", "public.url-name", "public.file-url", "NSFilenamesPboardType"])
    }
    if !hasText {
      if board.availableType(from: [.fileURL, .png, .tiff]) == nil {
        resolve(["public.plain-text"])
      } else if wholeContent, !resolve(["public.png"]) {
        resolve(["public.tiff"])
      }
    }
    if ownerTimedOut {
      return .ownerTimedOut
    }
    let slow = ProcessInfo.processInfo.systemUptime - started > quickReadSeconds
    return slow && board.changeCount != generation && !stillHoldsWhatWasDelivered()
      ? .replaced : .ready
  }

  private func resolveText() -> Bool {
    let text = timed { board.string(forType: .string) }
    delivered[.string] = text.flatMap { $0.data(using: .utf8) }
    return !(text ?? "").isEmpty
  }

  @discardableResult
  private func resolve(_ types: [String]) -> Bool {
    var found = false
    for item in board.pasteboardItems ?? [] {
      for type in types.map({ NSPasteboard.PasteboardType($0) }) where item.types.contains(type) {
        if ownerTimedOut {
          return found
        }
        if let data = timed({ item.data(forType: type) }), !data.isEmpty {
          found = true
          delivered[type] = delivered[type] ?? data
        }
      }
    }
    return found
  }

  private func timed<Value>(_ read: () -> Value?) -> Value? {
    let asked = ProcessInfo.processInfo.systemUptime
    let value = read()
    // AppKit gave up on the owner, and would wait as long again for the next reader.
    if value == nil, ProcessInfo.processInfo.systemUptime - asked > 60 {
      ownerTimedOut = true
    }
    return value
  }

  /// Clipboard sync and history tools can republish the same copy while it is being delivered.
  private func stillHoldsWhatWasDelivered() -> Bool {
    !delivered.isEmpty && delivered.allSatisfy { type, data in
      type == .string
        ? board.string(forType: type)?.data(using: .utf8) == data : board.data(forType: type) == data
    }
  }
}

/// A blocked read keeps waiting for the old owner, so a separate Carbon client watches for a newer copy.
func exitWhenReplaced() {
  Thread.detachNewThread {
    var client: Pasteboard?
    Thread.sleep(forTimeInterval: 0.05)
    guard PasteboardCreate(kPasteboardClipboard as CFString, &client) == noErr, let client else {
      return
    }
    _ = PasteboardSynchronize(client)
    Thread.sleep(forTimeInterval: quickReadSeconds)
    while !PasteboardSynchronize(client).contains(.modified) {
      if getppid() == 1 {
        _exit(0)
      }
      Thread.sleep(forTimeInterval: 0.1)
    }
    // The read may be about to finish with a republished copy; only a stuck one is abandoned.
    Thread.sleep(forTimeInterval: 1)
    _exit(SettleExit.replaced.rawValue)
  }
}

if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "settle-pasteboard" {
  var started: UInt8 = 0x72
  _ = write(STDOUT_FILENO, &started, 1)
  // Under pasteboard privacy this process would raise its own prompt; leave the read to Orca.
  if NSPasteboard.general.responds(to: NSSelectorFromString("accessBehavior")),
     (NSPasteboard.general.value(forKey: "accessBehavior") as? Int) != 2 {
    exit(SettleExit.ready.rawValue)
  }
  exitWhenReplaced()
  exit(PasteboardSettler().settle(wholeContent: CommandLine.arguments[2] == "content").rawValue)
}

for _ in 0..<2 {
  if let snapshot = readStableSnapshot() {
    let encoded = try JSONEncoder().encode(snapshot)
    print(String(decoding: encoded, as: UTF8.self))
    exit(0)
  }
}
exit(1)
