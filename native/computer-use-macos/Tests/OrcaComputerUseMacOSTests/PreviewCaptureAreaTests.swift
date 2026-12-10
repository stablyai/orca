import CoreGraphics
@testable import OrcaComputerUseMacOSCore
import XCTest

final class PreviewCaptureAreaTests: XCTestCase {
    func testUsesTheActualPixelCropAndTheWholeDisplayEvenWhenTheWindowSpansDisplays() {
        let window = CGRect(x: -1650, y: -436, width: 400, height: 300)
        XCTAssertEqual(PreviewCaptureArea.window(window, imageHeight: 600, trimmedPixels: 55), [
            "x": 0, "y": 27.5, "width": 400, "height": 272.5, "windowWidth": 400, "windowHeight": 300,
        ])
        let display = CGRect(x: -1600, y: -600, width: 1200, height: 656)
        XCTAssertEqual(PreviewCaptureArea.area(display, window: window), [
            "x": 50, "y": -164, "width": 1200, "height": 656, "windowWidth": 400, "windowHeight": 300,
        ])
    }
}
