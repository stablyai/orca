import XCTest

@testable import OrcaComputerUseMacOSCore

final class ForegroundEffectTests: XCTestCase {
    func testSortableTabWithTruncatedTitlePressesInBackground() {
        let tab = ForegroundEffect.Node(role: "AXButton", roleDescription: "sortable", labels: ["A long chat title cut short\u{2026}"])
        XCTAssertNil(ForegroundEffect.ofPress([tab]))
    }

    func testPlainButtonEndingInEllipsisStillOpensDialog() {
        let button = ForegroundEffect.Node(role: "AXButton", roleDescription: "button", labels: ["Save\u{2026}"])
        XCTAssertEqual(ForegroundEffect.ofPress([button]), .opensDialog)
    }

    func testPressReadsSortableExemptionOnlyForPossibleDialogs() {
        func node(_ role: String?, _ attributes: [String: String], expectsRoleDescription: Bool = false) -> ForegroundEffect.Node {
            var reads: [String] = []
            let result = BackgroundInputTransport.pressNode(role: role, inWebContent: false) {
                reads.append($0)
                return attributes[$0]
            }
            var expected = role == "AXButton" ? ["AXTitle", "AXDescription"] : []
            if expectsRoleDescription { expected.append("AXRoleDescription") }
            XCTAssertEqual(reads.sorted(), expected.sorted())
            return result
        }

        let save = node("AXButton", ["AXTitle": "Save"])
        let dialog = node("AXButton", ["AXTitle": "Save… "], expectsRoleDescription: true)
        let tab = node("AXButton", ["AXTitle": "Chat...", "AXRoleDescription": "sortable"], expectsRoleDescription: true)
        let parent = node("AXButton", ["AXTitle": "Save", "AXDescription": "Save...\n"], expectsRoleDescription: true)
        let text = node("AXStaticText", ["AXTitle": "Loading…"])
        XCTAssertNil(ForegroundEffect.ofPress([save]))
        XCTAssertNil(ForegroundEffect.ofPress([tab]))
        XCTAssertNil(ForegroundEffect.ofPress([text, node("AXButton", [:])]))
        XCTAssertEqual(ForegroundEffect.ofPress([dialog]), .opensDialog)
        XCTAssertEqual(ForegroundEffect.ofPress([tab, parent]), .opensDialog)
        XCTAssertEqual(ForegroundEffect.ofPress([node(nil, [:]), node("AXPopUpButton", [:])]), .showsMenu)
    }
}
