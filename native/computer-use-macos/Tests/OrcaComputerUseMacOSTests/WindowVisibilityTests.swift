@testable import OrcaComputerUseMacOSCore
import XCTest

final class WindowVisibilityTests: XCTestCase {
    func testOffStageWindowRefusesPointerAndTakesKeysOnlyInStrip() {
        XCTAssertFalse(WindowVisibility.offStage(inStrip: true).takesBackgroundPointer)
        XCTAssertFalse(WindowVisibility.offStage(inStrip: false).takesBackgroundPointer)
        XCTAssertTrue(WindowVisibility.offStage(inStrip: true).takesBackgroundKeys)
        XCTAssertFalse(WindowVisibility.offStage(inStrip: false).takesBackgroundKeys)
    }
}
