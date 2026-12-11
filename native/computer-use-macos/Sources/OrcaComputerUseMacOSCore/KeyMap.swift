import CoreGraphics
import Foundation

public struct KeyModifier: Equatable, Sendable {
    public let keyCode: CGKeyCode
    public let flag: CGEventFlags

    public init(keyCode: CGKeyCode, flag: CGEventFlags) {
        self.keyCode = keyCode
        self.flag = flag
    }
}

public struct ParsedKey: Equatable, Sendable {
    public let keyCode: CGKeyCode
    public let modifiers: [KeyModifier]

    public init(keyCode: CGKeyCode, modifiers: [KeyModifier]) {
        self.keyCode = keyCode
        self.modifiers = modifiers
    }

    public var isSelectAll: Bool {
        keyCode == 0 && modifiers.count == 1 && modifiers[0].flag == .maskCommand
    }
}

public enum KeyMap {
    private static let shiftModifier = KeyModifier(keyCode: 56, flag: .maskShift)
    // Why: trim ASCII whitespace only so non-ASCII/control characters cannot bypass upstream validation.
    private static let asciiWhitespace = CharacterSet(charactersIn: " \t\r\n")

    public static func parse(_ spec: String) throws -> ParsedKey {
        guard let parts = tokenize(spec) else {
            throw ActionArgumentValidationError("unsupported key '\(spec)'")
        }
        var modifiers: [KeyModifier] = []
        var keyName: String?
        for part in parts {
            if let modifier = modifier(part) {
                if !modifiers.contains(where: { $0.flag == modifier.flag }) {
                    modifiers.append(modifier)
                }
            } else {
                guard keyName == nil else {
                    throw ActionArgumentValidationError("unsupported key '\(spec)'")
                }
                keyName = part
            }
        }
        guard let keyName else {
            throw ActionArgumentValidationError("unsupported key '\(spec)'")
        }
        if keyName == "+" {
            // Why: '+' on a US ANSI layout is Shift+= (keyCode 24); avoid duplicating Shift if already present.
            if !modifiers.contains(where: { $0.flag == .maskShift }) {
                modifiers.append(shiftModifier)
            }
            return ParsedKey(keyCode: 24, modifiers: modifiers)
        }
        guard let keyCode = codes[keyName] else {
            throw ActionArgumentValidationError("unsupported key '\(spec)'")
        }
        return ParsedKey(keyCode: keyCode, modifiers: modifiers)
    }

    public static func parseModifiers(_ spec: String?) throws -> [KeyModifier] {
        guard let spec else {
            return []
        }
        let parts = spec.split(separator: "+", omittingEmptySubsequences: false)
            .map { String($0).trimmingCharacters(in: asciiWhitespace).lowercased() }
        guard !parts.isEmpty, !parts.contains(where: \.isEmpty) else {
            throw ActionArgumentValidationError("click modifiers require modifier keys only")
        }
        var modifiers: [KeyModifier] = []
        for part in parts {
            guard let modifier = modifier(part) else {
                throw ActionArgumentValidationError("unsupported click modifier '\(part)'")
            }
            if !modifiers.contains(where: { $0.flag == modifier.flag }) {
                modifiers.append(modifier)
            }
        }
        return modifiers
    }

    private static func tokenize(_ spec: String) -> [String]? {
        let trimmed = spec.trimmingCharacters(in: asciiWhitespace)
        guard !trimmed.isEmpty else {
            return nil
        }
        if trimmed == "+" {
            return ["+"]
        }
        let rawParts = trimmed.split(separator: "+", omittingEmptySubsequences: false)
            .map { String($0).trimmingCharacters(in: asciiWhitespace).lowercased() }
        let parts: [String]
        // Why: a trailing "+ +" or "++" represents a literal '+' key after the '+' chord separator.
        if rawParts.count >= 3, rawParts[rawParts.count - 1].isEmpty, rawParts[rawParts.count - 2].isEmpty {
            parts = Array(rawParts.dropLast(2)) + ["+"]
        } else {
            parts = rawParts
        }
        guard !parts.contains(where: \.isEmpty) else {
            return nil
        }
        return parts
    }

    private static func modifier(_ part: String) -> KeyModifier? {
        switch part {
        case "cmd", "command", "meta", "super", "win", "cmdorctrl", "commandorcontrol":
            return KeyModifier(keyCode: 55, flag: .maskCommand)
        case "ctrl", "control":
            return KeyModifier(keyCode: 59, flag: .maskControl)
        case "alt", "option":
            return KeyModifier(keyCode: 58, flag: .maskAlternate)
        case "shift":
            return shiftModifier
        default:
            return nil
        }
    }

    private static let codes: [String: CGKeyCode] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
        "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19,
        "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28,
        "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "return": 36,
        "enter": 36, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43,
        "/": 44, "n": 45, "m": 46, ".": 47, "tab": 48, "space": 49, "`": 50,
        "backspace": 51, "delete": 51, "escape": 53, "esc": 53, "left": 123, "right": 124,
        "down": 125, "up": 126, "insert": 114, "home": 115, "pageup": 116, "page_up": 116,
        "forwarddelete": 117, "end": 119, "pagedown": 121, "page_down": 121,
    ]
}
