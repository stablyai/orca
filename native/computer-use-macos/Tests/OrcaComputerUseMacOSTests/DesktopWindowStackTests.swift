@testable import OrcaComputerUseMacOSCore
import XCTest

final class DesktopWindowStackTests: XCTestCase {
    private let window = CGRect(x: 152, y: 74, width: 656, height: 422)
    private let notchOverlay = CGRect(x: 436, y: -4, width: 640, height: 222)

    private func decides(_ bounds: CGRect, layer: Int, ignoringOverlays: Bool) -> Bool {
        DesktopWindowStack.decides(bounds: bounds, layer: layer, point: CGPoint(x: window.midX, y: window.midY),
                                   selection: window, ignoringOverlays: ignoringOverlays)
    }

    func testWholeWindowPickLooksPastAnOverlay() {
        XCTAssertFalse(decides(notchOverlay, layer: 27, ignoringOverlays: true))
        XCTAssertTrue(decides(window, layer: 0, ignoringOverlays: true))
    }

    func testNormalWindowStillCoversAWholeWindowPick() {
        XCTAssertTrue(decides(notchOverlay, layer: 0, ignoringOverlays: true))
    }

    func testOtherPicksStillStopAtAnOverlay() {
        XCTAssertTrue(decides(notchOverlay, layer: 27, ignoringOverlays: false))
    }
}
