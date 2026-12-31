@testable import OrcaComputerUseMacOSCore
import CoreFoundation
import XCTest

private final class FakeTextEntries: TextEntryClickAccessibility {
    enum Write { case accepted, refused, ignored, timeout }
    struct Timeout: Error {}
    var focusWrite = Write.accepted
    var caretWrite = Write.accepted
    var focused = "tab"
    var unanswered = false
    var hideValue = false
    var hideSelection = false
    var selectionOnFocus: CFRange?
    var value: String? = "a\u{1F600}"
    var selection: CFRange?

    func focusedElementIs(_ element: String) -> Bool? {
        unanswered ? nil : focused == element
    }

    func setFocused(_ element: String) throws -> Bool {
        switch focusWrite {
        case .timeout: throw Timeout()
        case .refused: return false
        case .ignored: return true
        case .accepted:
            focused = element
            selection = selectionOnFocus ?? value.map { CFRange(location: 0, length: $0.utf16.count) }
            return true
        }
    }

    func valueLength(of element: String) -> Int? { hideValue ? nil : value?.utf16.count }
    func characterCount(of element: String) -> Int? { valueLength(of: element) }
    func selectedTextRange(_ element: String) -> CFRange? { hideSelection ? nil : selection }

    func collapseSelectionToEnd(_ element: String, length: Int) -> Bool {
        if caretWrite == .ignored { return true }
        guard caretWrite == .accepted else { return false }
        selection = CFRange(location: length, length: 0)
        return true
    }
}

final class TextEntryClickFocusTests: XCTestCase {
    func testOnlyPresslessNativeEntriesBypassThePressChain() {
        for role in ["AXTextField", "AXSearchField", "AXComboBox", "AXTextArea"] {
            let ax = FakeTextEntries()
            for actions in [["AXPress"], ["AXConfirm", "axPRESS", "AXOpen"]] {
                XCTAssertEqual(TextEntryClickFocus.route("width", role: role, actions: actions, inWebArea: false, ax: ax), .standard)
            }
            XCTAssertEqual(TextEntryClickFocus.route("width", role: role, actions: ["AXConfirm"], inWebArea: true, ax: ax), .standard)
            XCTAssertEqual(ax.focused, "tab")
            XCTAssertEqual(TextEntryClickFocus.route("width", role: role, actions: [], inWebArea: false, ax: ax), .focused)
            XCTAssertEqual(ax.focused, "width")
        }
        for role in ["AXTabGroup", "AXUnknown", "axtextfield"] {
            XCTAssertEqual(TextEntryClickFocus.route("tab", role: role, actions: [], inWebArea: false, ax: FakeTextEntries()), .standard)
        }
    }

    func testFocusAndCaretMustLandOrUseThePointerInsteadOfConfirmOrOpen() {
        func click(_ ax: FakeTextEntries) -> TextEntryClickFocus.Route {
            TextEntryClickFocus.route("width", role: "AXTextField", actions: ["AXConfirm", "AXOpen"], inWebArea: false, ax: ax)
        }
        let ax = FakeTextEntries()
        XCTAssertEqual(click(ax), .focused)
        XCTAssertEqual(ax.focused, "width")
        XCTAssertEqual(ax.selection?.location, 3, "the caret follows the last UTF-16 code unit")
        XCTAssertEqual(ax.selection?.length, 0)

        ax.selection = CFRange(location: 0, length: 1)
        ax.focusWrite = .timeout
        XCTAssertEqual(click(ax), .focused, "an already focused field needs no write")
        XCTAssertEqual(ax.selection?.length, 1)

        for failure in [FakeTextEntries.Write.refused, .ignored, .timeout] {
            let entry = FakeTextEntries()
            entry.focusWrite = failure
            XCTAssertEqual(click(entry), .pointer)
            XCTAssertEqual(entry.focused, "tab")
            XCTAssertNil(entry.selection)
        }
        // Focusing can land a caret that is not the whole value; a click must not move it (#67299).
        let caret = FakeTextEntries()
        caret.selectionOnFocus = CFRange(location: 1, length: 0)
        XCTAssertEqual(click(caret), .focused)
        XCTAssertEqual(caret.selection?.location, 1, "a caret left by the focus write stays where the app put it")
        XCTAssertEqual(caret.selection?.length, 0)
        let partial = FakeTextEntries()
        partial.selectionOnFocus = CFRange(location: 0, length: 1)
        XCTAssertEqual(click(partial), .focused)
        XCTAssertEqual(partial.selection?.length, 1)

        let unreadable = FakeTextEntries()
        unreadable.selectionOnFocus = CFRange(location: 1, length: 0)
        unreadable.hideSelection = true
        XCTAssertEqual(click(unreadable), .pointer)
        XCTAssertEqual(unreadable.selection?.location, 1, "do not move a hidden caret before the pointer fallback")

        let inconsistent = FakeTextEntries()
        inconsistent.selectionOnFocus = CFRange(location: 0, length: 4)
        XCTAssertEqual(click(inconsistent), .pointer)
        XCTAssertEqual(inconsistent.selection?.length, 4, "do not collapse a range larger than the reported value")
        inconsistent.selection = CFRange(location: kCFNotFound, length: 0)
        XCTAssertEqual(click(inconsistent), .pointer, "a missing location is not a confirmed caret")
        for range in [CFRange(location: 1, length: -1), CFRange(location: 4, length: 0),
                      CFRange(location: 1, length: 3), CFRange(location: 1, length: 4)] {
            inconsistent.selection = range
            XCTAssertEqual(click(inconsistent), .pointer, "an out-of-bounds range is not a verified selection")
            XCTAssertEqual(inconsistent.selection?.location, range.location)
            XCTAssertEqual(inconsistent.selection?.length, range.length)
        }
        inconsistent.selection = CFRange(location: 3, length: 0)
        XCTAssertEqual(click(inconsistent), .focused, "a caret at the UTF-16 end is valid")
        inconsistent.selection = CFRange(location: 1, length: 2)
        XCTAssertEqual(click(inconsistent), .focused, "a selection ending at the UTF-16 boundary is valid")
        XCTAssertEqual(inconsistent.selection?.length, 2)
        inconsistent.hideValue = true
        inconsistent.selection = CFRange(location: 1, length: Int.max)
        XCTAssertEqual(click(inconsistent), .pointer, "an overflowing end is invalid even without a value")

        let unknown = FakeTextEntries()
        unknown.unanswered = true
        XCTAssertEqual(click(unknown), .pointer)
        XCTAssertEqual(unknown.selection?.length, 3, "do not edit a selection without confirmed focus")

        for failure in [FakeTextEntries.Write.refused, .ignored] {
            let entry = FakeTextEntries()
            entry.caretWrite = failure
            XCTAssertEqual(click(entry), .pointer, "a selection that stayed on could replace the value")
        }
        let retry = FakeTextEntries()
        retry.caretWrite = .ignored
        XCTAssertEqual(click(retry), .pointer)
        // The background pointer can be blocked after the focus write selected the whole value.
        retry.focusWrite = .refused
        XCTAssertEqual(click(retry), .pointer, "focus alone does not make a retry safe")
        retry.caretWrite = .accepted
        XCTAssertEqual(click(retry), .focused)
        XCTAssertEqual(retry.selection?.location, 3)
        XCTAssertEqual(retry.selection?.length, 0)

        let suffix = FakeTextEntries()
        suffix.selectionOnFocus = CFRange(location: 1, length: 2)
        suffix.hideValue = true
        XCTAssertEqual(click(suffix), .focused, "a selection starting after zero cannot cover the whole text")
        XCTAssertEqual(suffix.selection?.length, 2)

        let hidden = FakeTextEntries()
        hidden.hideValue = true
        XCTAssertEqual(click(hidden), .pointer, "a missing value does not rule out a selection")
        let empty = FakeTextEntries()
        empty.value = ""
        empty.caretWrite = .refused
        XCTAssertEqual(click(empty), .focused)
        empty.focused = "tab"
        empty.hideSelection = true
        XCTAssertEqual(click(empty), .focusedWithoutRange)
        XCTAssertEqual(click(empty), .focusedWithoutRange, "an empty field needs no pointer, but its range was not read")
        empty.value = "abc"
        XCTAssertEqual(click(empty), .pointer, "unreadable selection can cover a nonempty value")
        let opaque = FakeTextEntries()
        opaque.hideValue = true
        opaque.hideSelection = true
        XCTAssertEqual(click(opaque), .pointer, "an unreadable selection can still cover the whole value")
        XCTAssertEqual(click(opaque), .pointer)
        opaque.hideSelection = false
        opaque.selection = CFRange(location: NSNotFound, length: 0)
        XCTAssertEqual(click(opaque), .pointer, "a missing Cocoa location is not a caret even without a length bound")
        opaque.selection = CFRange(location: 1, length: 0)
        XCTAssertEqual(click(opaque), .focused, "a real caret does not require a readable value")
        XCTAssertEqual(opaque.selection?.location, 1)
    }
}
