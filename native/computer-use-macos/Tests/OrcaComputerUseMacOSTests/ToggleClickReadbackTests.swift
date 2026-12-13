@testable import OrcaComputerUseMacOSCore
import XCTest

private struct FakeToggles: ToggleClickAccessibility {
    var roles: [String: String]
    var values: [String: Int]

    func role(of element: String) -> String? {
        roles[element]
    }

    func toggleValue(of element: String) -> Int? {
        values[element]
    }
}

final class ToggleClickReadbackTests: XCTestCase {
    func testCheckboxPressVerifiesOnlyWhenItsValueChanged() {
        // Reproduces #63956: AXPress toggled TextEdit's bold checkbox from 0 to 1 yet reported unverified.
        var ax = FakeToggles(roles: ["bold": "AXCheckBox"], values: ["bold": 0])
        let before = ToggleClickReadback.valueBeforePress("bold", ax: ax)
        XCTAssertEqual(before, 0)
        XCTAssertFalse(ToggleClickReadback.changed("bold", from: 0, ax: ax))
        ax.values["bold"] = 1
        XCTAssertTrue(ToggleClickReadback.changed("bold", from: 0, ax: ax))
        ax.values.removeValue(forKey: "bold")
        XCTAssertFalse(ToggleClickReadback.changed("bold", from: 0, ax: ax))
    }

    func testOnlyTogglesWhoseValueAPressCanChangeAreRead() {
        let ax = FakeToggles(
            roles: ["on": "AXRadioButton", "off": "AXRadioButton", "triangle": "AXDisclosureTriangle", "button": "AXButton", "bare": "AXCheckBox"],
            values: ["on": 1, "off": 0, "triangle": 1, "button": 1]
        )
        XCTAssertNil(ToggleClickReadback.valueBeforePress("on", ax: ax))
        XCTAssertEqual(ToggleClickReadback.valueBeforePress("off", ax: ax), 0)
        XCTAssertEqual(ToggleClickReadback.valueBeforePress("triangle", ax: ax), 1)
        XCTAssertNil(ToggleClickReadback.valueBeforePress("button", ax: ax))
        XCTAssertNil(ToggleClickReadback.valueBeforePress("bare", ax: ax))
    }
}
