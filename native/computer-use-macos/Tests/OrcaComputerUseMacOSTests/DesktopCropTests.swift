import XCTest
import OrcaComputerUseMacOSCore

final class DesktopCropTests: XCTestCase {
    func testSelectionNeverExpandsOnSecondaryRetinaDisplay() throws {
        let screen = CGRect(x: -1200, y: -300, width: 1200, height: 900)
        let rect = CGRect(x: -1199.75, y: -298.5, width: 12, height: 9.75)
        let crop = try XCTUnwrap(DesktopCrop(rect, display: screen, scale: 2))
        XCTAssertEqual(crop.source, CGRect(x: 0.5, y: 1.5, width: 11.5, height: 9.5))
        XCTAssertEqual(crop.width, 23)
        XCTAssertEqual(crop.height, 19)
        XCTAssertNil(DesktopCrop(rect.offsetBy(dx: -1, dy: 0), display: screen, scale: 2))
        XCTAssertNil(DesktopCrop(screen, display: screen, scale: 2))
        XCTAssertNil(DesktopCrop(CGRect(x: -40, y: 0, width: 0.1, height: 2), display: screen, scale: 1))
    }

    func testWholeWindowFitsChatImageLimits() throws {
        for size in [CGSize(width: 1728, height: 1080), CGSize(width: 3440, height: 1415), CGSize(width: 1080, height: 5120)] {
            let screen = CGRect(origin: .zero, size: CGSize(width: size.width, height: size.height + 25))
            let window = CGRect(origin: CGPoint(x: 0, y: 25), size: size)
            let scale = DesktopCrop.fittingScale(size, preferred: 2)
            let crop = try XCTUnwrap(DesktopCrop(window, display: screen, scale: scale))
            XCTAssertLessThanOrEqual(max(crop.width, crop.height), 2000)
            XCTAssertGreaterThanOrEqual(max(crop.width, crop.height), 1998)
        }
        XCTAssertEqual(DesktopCrop.fittingScale(CGSize(width: 400, height: 300), preferred: 2), 2)
    }
}
