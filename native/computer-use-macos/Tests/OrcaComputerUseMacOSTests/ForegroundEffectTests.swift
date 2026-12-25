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
}
