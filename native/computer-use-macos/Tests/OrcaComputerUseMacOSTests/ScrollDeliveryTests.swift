import Foundation
@testable import OrcaComputerUseMacOSCore
import XCTest

final class ScrollDeliveryTests: XCTestCase {
    private final class FakeScrollAX: ScrollDeliveryAccessibility {
        var actions = ["AXScrollUpByPage", "AXScrollDownByPage"]
        var value: Double?
        let step: Double
        let inverted: Bool
        var ignoreActions = Set<String>()
        var performed: [String] = []

        init(value: Double?, step: Double = 0.36, inverted: Bool = false) {
            self.value = value
            self.step = step
            self.inverted = inverted
        }

        func availableActions(of element: String) -> [String] { actions }

        func scrollBarReading(of element: String, axis: ScrollDirection.Axis) -> ScrollBarReading? {
            value.map { ScrollBarReading(value: $0) }
        }

        func runAction(_ action: String, on element: String) throws -> Bool {
            performed.append(action)
            guard !ignoreActions.contains(action), let current = value else { return true }
            let sign: Double
            switch action {
            case "AXScrollDownByPage", "AXScrollRightByPage": sign = inverted ? -1 : 1
            case "AXScrollUpByPage", "AXScrollLeftByPage": sign = inverted ? 1 : -1
            default: return false
            }
            value = min(1, max(0, current + sign * step))
            return true
        }

        func waitForScrollBarChange(of element: String, axis: ScrollDirection.Axis, from previous: Double, tolerance: Double) -> ScrollBarReading? {
            scrollBarReading(of: element, axis: axis)
        }
    }

    func testNormalScrollDownMovesTowardOneAndVerifies() throws {
        let ax = FakeScrollAX(value: 0.2, step: 0.3, inverted: false)
        let outcome = try ScrollDelivery.performPageScroll(scrollArea: "chat", direction: .down, pageCount: 2, knownInverted: false, ax: ax)
        XCTAssertEqual(ax.performed, ["AXScrollDownByPage", "AXScrollDownByPage"])
        XCTAssertEqual(outcome, .moved(actionName: "AXScrollDownByPage", position: ScrollPositionReport(axis: .vertical, before: 0.2, after: 0.8), verified: true, detectedInverted: false))
    }

    func testInvertedScrollAreaUndoesWrongDirectionAndMovesRequestedWay() throws {
        let ax = FakeScrollAX(value: 0.8447, step: 0.36, inverted: true)
        let outcome = try ScrollDelivery.performPageScroll(scrollArea: "chat", direction: .down, pageCount: 1, knownInverted: false, ax: ax)
        XCTAssertEqual(ax.performed, ["AXScrollDownByPage", "AXScrollUpByPage", "AXScrollUpByPage"])
        XCTAssertEqual(outcome, .moved(actionName: "AXScrollUpByPage", position: ScrollPositionReport(axis: .vertical, before: 0.8447, after: 1.0), verified: true, detectedInverted: true))
    }

    func testCachedInvertedScrollAreaMovesDirectlyWithoutBounce() throws {
        let ax = FakeScrollAX(value: 1.0, step: 0.36, inverted: true)
        let outcome = try ScrollDelivery.performPageScroll(scrollArea: "chat", direction: .up, pageCount: 1, knownInverted: true, ax: ax)
        XCTAssertEqual(ax.performed, ["AXScrollDownByPage"])
        XCTAssertEqual(outcome, .moved(actionName: "AXScrollDownByPage", position: ScrollPositionReport(axis: .vertical, before: 1.0, after: 0.64), verified: true, detectedInverted: true))
    }

    func testInvertedScrollAreaAtBottomProbesOppositeActionForUp() throws {
        let ax = FakeScrollAX(value: 1.0, step: 0.36, inverted: true)
        let outcome = try ScrollDelivery.performPageScroll(scrollArea: "chat", direction: .up, pageCount: 1, knownInverted: false, ax: ax)
        XCTAssertEqual(ax.performed, ["AXScrollUpByPage", "AXScrollDownByPage"])
        XCTAssertEqual(outcome, .moved(actionName: "AXScrollDownByPage", position: ScrollPositionReport(axis: .vertical, before: 1.0, after: 0.64), verified: true, detectedInverted: true))
    }

    func testScrollDownAtBottomBoundaryDoesNotJumpUpOnInvertedApp() throws {
        let ax = FakeScrollAX(value: 1.0, step: 0.36, inverted: true)
        let outcome = try ScrollDelivery.performPageScroll(scrollArea: "chat", direction: .down, pageCount: 1, knownInverted: false, ax: ax)
        XCTAssertEqual(ax.performed, [])
        XCTAssertEqual(outcome, .atBoundary(actionName: "AXScrollDownByPage", position: ScrollPositionReport(axis: .vertical, before: 1.0, after: 1.0)))
    }

    func testNoOpInteriorActionDoesNotBlindlyProbeOppositeAction() throws {
        let ax = FakeScrollAX(value: 0.5, step: 0.3, inverted: false)
        ax.ignoreActions = ["AXScrollDownByPage"]
        let outcome = try ScrollDelivery.performPageScroll(scrollArea: "chat", direction: .down, pageCount: 1, knownInverted: false, ax: ax)
        XCTAssertEqual(ax.performed, ["AXScrollDownByPage"])
        XCTAssertEqual(outcome, .noEffect(actionName: "AXScrollDownByPage", position: ScrollPositionReport(axis: .vertical, before: 0.5, after: 0.5)))
    }

    func testClassifyPointerScrollDistinguishesNativeAndWebNoOps() {
        let before = ScrollBarReading(value: 0.5)
        XCTAssertEqual(ScrollDelivery.classifyPointerScroll(before: before, after: ScrollBarReading(value: 0.8), direction: .down, crossedWebArea: false), .verified(ScrollPositionReport(axis: .vertical, before: 0.5, after: 0.8)))
        XCTAssertEqual(ScrollDelivery.classifyPointerScroll(before: before, after: ScrollBarReading(value: 0.2), direction: .down, crossedWebArea: false), .wrongDirection(ScrollPositionReport(axis: .vertical, before: 0.5, after: 0.2)))
        XCTAssertEqual(ScrollDelivery.classifyPointerScroll(before: before, after: before, direction: .down, crossedWebArea: false), .unchangedNative(ScrollPositionReport(axis: .vertical, before: 0.5, after: 0.5), atBoundary: false))
        XCTAssertEqual(ScrollDelivery.classifyPointerScroll(before: before, after: before, direction: .down, crossedWebArea: true), .unchangedWeb(ScrollPositionReport(axis: .vertical, before: 0.5, after: 0.5)))
    }
}
