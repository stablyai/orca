import CoreGraphics
@testable import OrcaComputerUseMacOSCore
import XCTest

final class StageManagerWindowsTests: XCTestCase {
    func testStripThumbnailIsOffStageButTitlebarDifferenceIsNot() {
        let chromeFrame = CGRect(x: 80, y: 33, width: 1280, height: 891)
        // Reproduces #65707: Chrome in another stage read 174x172 from CoreGraphics, 1280x891 from accessibility.
        XCTAssertTrue(StageManagerWindows.isOffStage(windowServerBounds: CGRect(x: -271, y: 645, width: 174, height: 172), accessibilityFrame: chromeFrame))
        XCTAssertFalse(StageManagerWindows.isOffStage(windowServerBounds: chromeFrame, accessibilityFrame: chromeFrame))
        XCTAssertFalse(StageManagerWindows.isOffStage(windowServerBounds: CGRect(x: 80, y: 33, width: 1280, height: 863), accessibilityFrame: chromeFrame))
    }
}
