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
        let children: [PreviewTitleBar.Child] = buttons.map { (true, $0) } + [(false, content), (false, toolbar)]
        XCTAssertEqual(PreviewTitleBar.inspect(window: window, now: { 0 }, children: { _ in children }) { child, _ in child }, 28)
    }

    func testKeepsUnifiedFullBleedAndTabbedLayouts() {
        // Content or a tab strip that starts at the window's top shares its row with the buttons.
        let fullBleed = CGRect(x: 100, y: 200, width: 380, height: 300)
        XCTAssertEqual(PreviewTitleBar.height(window: window, buttons: buttons, content: [fullBleed]), 0)
        let unifiedToolbar = CGRect(x: 170, y: 200, width: 310, height: 52)
        XCTAssertEqual(PreviewTitleBar.height(window: window, buttons: buttons, content: [unifiedToolbar]), 0)
    }

    func testMissingGeometryCannotHideAUnifiedToolbarAmongOtherwiseCroppableChildren() {
        let body = CGRect(x: 100, y: 228, width: 380, height: 272)
        let children: [PreviewTitleBar.Child?] = [(true, buttons[0]), (false, body), nil]
        let height = PreviewTitleBar.inspect(window: window, now: { 0 }, children: { _ in [0, 1, 2, 3] }) { index, _ in
            guard index < children.count else { XCTFail("Read continued after missing geometry"); return nil }
            return children[index]
        }
        XCTAssertEqual(height, 0)
    }

    func testReadsShareOneDeadlineAndAbandonEvenACompleteButLateMeasurement() {
        var time = 10.0
        let body = CGRect(x: 100, y: 228, width: 380, height: 272)
        let children: [PreviewTitleBar.Child] = [(true, buttons[0]), (false, body)]
        let height = PreviewTitleBar.inspect(window: window, now: { time }, children: { _ in
            time += 0.04
            return children
        }, child: { child, timeout in
            XCTAssertEqual(Double(timeout), 10.1 - time, accuracy: 0.00001)
            time += 0.04
            return child
        })
        XCTAssertEqual(height, 0)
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
