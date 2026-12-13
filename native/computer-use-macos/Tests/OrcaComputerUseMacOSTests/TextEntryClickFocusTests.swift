@testable import OrcaComputerUseMacOSCore
import XCTest

private final class FakeTextEntries: TextEntryClickAccessibility {
    struct WriteTimeout: Error {}
    let roles = [
        "width": "AXTextField", "search": "AXSearchField", "combo": "AXComboBox",
        "area": "AXTextArea", "tab": "AXTabGroup", "lowercase": "axtextfield"
    ]
    var focused: String? = "tab"
    var ignoresWrite = false
    var writeTimesOut = false

    func role(of element: String) -> String? { roles[element] }
    func isFocused(_ element: String) -> Bool? { focused.map { $0 == element } }

    func setFocused(_ element: String) throws {
        if writeTimesOut { throw WriteTimeout() }
        if !ignoresWrite { focused = element }
    }
}

final class TextEntryClickFocusTests: XCTestCase {
    func testTextEntryClickTracksTheKeyboardReceiverNotWriteSuccess() throws {
        let ax = FakeTextEntries()
        for field in ["width", "search", "combo", "area"] {
            XCTAssertEqual(try TextEntryClickFocus.request(field, ax: ax), field)
            XCTAssertEqual(ax.focused, field)
        }

        XCTAssertFalse(TextEntryClickFocus.missed("area", observedFocus: nil, ax: ax))
        ax.writeTimesOut = true
        XCTAssertEqual(try TextEntryClickFocus.request("area", ax: ax), "area")
        XCTAssertNil(try TextEntryClickFocus.request("tab", ax: ax))
        XCTAssertNil(try TextEntryClickFocus.request("missing", ax: ax))
        XCTAssertNil(try TextEntryClickFocus.request("lowercase", ax: ax))
        XCTAssertThrowsError(try TextEntryClickFocus.request("width", ax: ax))

        ax.writeTimesOut = false
        ax.ignoresWrite = true
        XCTAssertEqual(try TextEntryClickFocus.request("width", ax: ax), "width")
        XCTAssertTrue(TextEntryClickFocus.missed("width", observedFocus: false, ax: ax))
        XCTAssertTrue(TextEntryClickFocus.missed("width", observedFocus: nil, ax: ax))
        XCTAssertFalse(TextEntryClickFocus.missed("width", observedFocus: true, ax: ax))
        ax.focused = "width"
        XCTAssertFalse(TextEntryClickFocus.missed("width", observedFocus: false, ax: ax))
        XCTAssertFalse(TextEntryClickFocus.missed("width", observedFocus: nil, ax: ax))
        ax.focused = nil
        XCTAssertTrue(TextEntryClickFocus.missed("width", observedFocus: false, ax: ax))
        XCTAssertFalse(TextEntryClickFocus.missed("width", observedFocus: nil, ax: ax))
        ax.ignoresWrite = false
        XCTAssertEqual(try TextEntryClickFocus.request("search", ax: ax), "search")
        XCTAssertEqual(ax.focused, "search")
    }
}
