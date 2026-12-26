import CoreGraphics
@testable import OrcaComputerUseMacOSCore
import XCTest

final class KeyMapTests: XCTestCase {
    private let cmd = KeyModifier(keyCode: 55, flag: .maskCommand)
    private let ctrl = KeyModifier(keyCode: 59, flag: .maskControl)
    private let shift = KeyModifier(keyCode: 56, flag: .maskShift)

    func testParsesBareAndModifiedPlusWithoutDuplicatingShift() throws {
        XCTAssertEqual(try KeyMap.parse("+"), ParsedKey(keyCode: 24, modifiers: [shift]))
        XCTAssertEqual(try KeyMap.parse(" + "), ParsedKey(keyCode: 24, modifiers: [shift]))
        XCTAssertEqual(try KeyMap.parse("cmd++"), ParsedKey(keyCode: 24, modifiers: [cmd, shift]))
        XCTAssertEqual(try KeyMap.parse("Cmd + +"), ParsedKey(keyCode: 24, modifiers: [cmd, shift]))
        XCTAssertEqual(try KeyMap.parse("ctrl+shift++"), ParsedKey(keyCode: 24, modifiers: [ctrl, shift]))
        XCTAssertEqual(try KeyMap.parse("shift + +"), ParsedKey(keyCode: 24, modifiers: [shift]))
    }

    func testParsesKeysAndHotkeysWithWhitespace() throws {
        let cmdA = try KeyMap.parse("Cmd + A")
        XCTAssertEqual(cmdA, ParsedKey(keyCode: 0, modifiers: [cmd]))
        XCTAssertTrue(cmdA.isSelectAll)

        XCTAssertEqual(try KeyMap.parse("cmd + c"), ParsedKey(keyCode: 8, modifiers: [cmd]))
        XCTAssertEqual(try KeyMap.parse(" space "), ParsedKey(keyCode: 49, modifiers: []))
        XCTAssertEqual(try KeyMap.parse("Cmd + Space"), ParsedKey(keyCode: 49, modifiers: [cmd]))
        XCTAssertFalse(try KeyMap.parse("Cmd + Shift + A").isSelectAll)
        XCTAssertFalse(try KeyMap.parse("Ctrl + A").isSelectAll)
    }

    func testRejectsEmptyMalformedAndMultiKeySpecs() {
        let invalid = [
            "",
            "   ",
            "++",
            "+++",
            "+ +",
            "cmd+",
            "cmd + ",
            "+a",
            "cmd++a",
            "cmd+++",
            "cmd+a+",
            "a+b",
            "a++",
            "cmd+shift",
            "cmd",
            "unknown",
            "cmd+\u{0085}q",
            "\u{0085}a\u{0085}",
        ]
        for spec in invalid {
            XCTAssertThrowsError(try KeyMap.parse(spec), "expected '\(spec)' to be rejected") { error in
                XCTAssertEqual(error as? ActionArgumentValidationError, ActionArgumentValidationError("unsupported key '\(spec)'"))
            }
        }
    }

    func testParseModifiersTrimsDeduplicatesAndRejectsInvalidTokens() throws {
        XCTAssertEqual(try KeyMap.parseModifiers(nil), [])
        XCTAssertEqual(try KeyMap.parseModifiers("Cmd + Shift + Cmd"), [cmd, shift])
        XCTAssertThrowsError(try KeyMap.parseModifiers("cmd+"))
        XCTAssertThrowsError(try KeyMap.parseModifiers("cmd+a"))
    }
}
