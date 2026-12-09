import CoreGraphics
@testable import OrcaComputerUseMacOSCore
import XCTest

final class PreviewTitleBarTests: XCTestCase {
    private let window = CGRect(x: 100, y: 200, width: 380, height: 300)
    private let buttons = [
        CGRect(x: 107, y: 206, width: 14, height: 16),
        CGRect(x: 127, y: 206, width: 14, height: 16),
        CGRect(x: 147, y: 206, width: 14, height: 16),
    ]

    func testTrimsOnlyTheStandaloneTitleBarAboveContentAndToolbar() {
        let toolbar = CGRect(x: 100, y: 228, width: 380, height: 38)
        let content = CGRect(x: 100, y: 266, width: 380, height: 234)
        XCTAssertEqual(PreviewTitleBar.height(window: window, buttons: buttons, content: [content, toolbar]), 28)
    }

    func testKeepsUnifiedFullBleedAndTabbedLayouts() {
        // Content or a tab strip that starts at the window's top shares its row with the buttons.
        let fullBleed = CGRect(x: 100, y: 200, width: 380, height: 300)
        XCTAssertEqual(PreviewTitleBar.height(window: window, buttons: buttons, content: [fullBleed]), 0)
        let unifiedToolbar = CGRect(x: 170, y: 200, width: 310, height: 52)
        XCTAssertEqual(PreviewTitleBar.height(window: window, buttons: buttons, content: [unifiedToolbar]), 0)
    }

    func testKeepsWindowsWithoutButtonsOrWithACustomTitleArea() {
        let content = CGRect(x: 100, y: 228, width: 380, height: 272)
        XCTAssertEqual(PreviewTitleBar.height(window: window, buttons: [], content: [content]), 0)
        let tallCustomHeader = CGRect(x: 100, y: 280, width: 380, height: 220)
        XCTAssertEqual(PreviewTitleBar.height(window: window, buttons: buttons, content: [tallCustomHeader]), 0)
        let buttonBelowContentTop = [CGRect(x: 107, y: 230, width: 14, height: 16)]
        XCTAssertEqual(PreviewTitleBar.height(window: window, buttons: buttonBelowContentTop, content: [content]), 0)
    }
}
