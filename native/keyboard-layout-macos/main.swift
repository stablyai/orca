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

// A slow clipboard source blocks its reader for up to two minutes, so Orca can have the data delivered
// here first; the pasteboard server keeps it, and Orca's own read then returns at once.
final class PasteboardSettler {
  private let board = NSPasteboard.general
  private var text: String?
  private var received: [(item: Int, type: NSPasteboard.PasteboardType, data: Data)] = []
  private var missedAny = false
  private var sourceTimedOut = false

  /// Reads what Orca's paste will read, in that order and no more. Returns true when Orca should now
  /// read for itself, false when it should paste only `text`, all that its reader would have got.
  func settle(maxTextBytes: Int) -> Bool {
    let generation = board.changeCount
    text = timed { board.string(forType: .string) }
    if (text?.utf8.count ?? 0) <= maxTextBytes {
      resolve(["public.url", "public.url-name", "public.file-url", "NSFilenamesPboardType"])
      if (text ?? "").isEmpty {
        if board.availableType(from: [.fileURL, .png, .tiff]) == nil {
          resolve(["public.plain-text"])
        } else {
          resolve([board.availableType(from: [.png]) == nil ? "public.tiff" : "public.png"])
        }
      }
    }
    // Clipboard sync can move the change count, or add types, while delivering this very copy.
    return !sourceTimedOut && (board.changeCount == generation || stillHoldsWhatWasReceived())
  }

  func writeText() {
    try? FileHandle.standardOutput.write(contentsOf: Data((text ?? "").utf8))
  }

  /// Like Orca, takes files from every item and anything else from the first item offering it.
  private func resolve(_ types: [String]) {
    let items = board.pasteboardItems ?? []
    for type in types.map({ NSPasteboard.PasteboardType($0) }) {
      let offering = items.indices.filter { items[$0].types.contains(type) }
      for index in type == .fileURL ? offering : Array(offering.prefix(1)) where !sourceTimedOut {
        if let data = timed({ items[index].data(forType: type) }) {
          received.append((index, type, data))
        } else {
          missedAny = true
        }
      }
    }
  }

  private func timed<Value>(_ read: () -> Value?) -> Value? {
    let asked = ProcessInfo.processInfo.systemUptime
    let value = read()
    // AppKit gave up on the source, and would wait as long again for the next reader.
    if value == nil, ProcessInfo.processInfo.systemUptime - asked > 60 {
      sourceTimedOut = true
    }
    return value
  }

  private func stillHoldsWhatWasReceived() -> Bool {
    guard !missedAny, text != nil || !received.isEmpty, board.string(forType: .string) == text else {
      return false
    }
    let items = board.pasteboardItems ?? []
    return received.allSatisfy { $0.item < items.count && items[$0.item].data(forType: $0.type) == $0.data }
  }
}

if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "settle-pasteboard" {
  try? FileHandle.standardOutput.write(contentsOf: Data([0x72]))
  // Under pasteboard privacy this process would raise its own prompt; leave the read to Orca.
  if NSPasteboard.general.responds(to: NSSelectorFromString("accessBehavior")),
     (NSPasteboard.general.value(forKey: "accessBehavior") as? Int) != 2 {
    exit(0)
  }
  let settler = PasteboardSettler()
  if settler.settle(maxTextBytes: Int(CommandLine.arguments[2]) ?? .max) {
    exit(0)
  }
  settler.writeText()
  exit(3)
}

for _ in 0..<2 {
  if let snapshot = readStableSnapshot() {
    let encoded = try JSONEncoder().encode(snapshot)
    print(String(decoding: encoded, as: UTF8.self))
    exit(0)
  }
}
exit(1)
