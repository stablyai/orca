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
        var scriptedReadings: [Double?]?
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
            if var readings = scriptedReadings, !readings.isEmpty {
                value = readings.removeFirst()
                scriptedReadings = readings
                return true
            }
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

    func testInvertedUndoOvershootCountsTowardRequestedPages() throws {
        let onePage = FakeScrollAX(value: 0.1, step: 0.36, inverted: true)
        let first = try ScrollDelivery.performPageScroll(scrollArea: "chat", direction: .down, pageCount: 1, knownInverted: false, ax: onePage)
        XCTAssertEqual(onePage.performed, ["AXScrollDownByPage", "AXScrollUpByPage"])
        XCTAssertEqual(first, .moved(actionName: "AXScrollUpByPage", position: ScrollPositionReport(axis: .vertical, before: 0.1, after: 0.36), verified: true, detectedInverted: true))

        let twoPages = FakeScrollAX(value: 0.1, step: 0.36, inverted: true)
        let second = try ScrollDelivery.performPageScroll(scrollArea: "chat", direction: .down, pageCount: 2, knownInverted: false, ax: twoPages)
        XCTAssertEqual(twoPages.performed, ["AXScrollDownByPage", "AXScrollUpByPage", "AXScrollUpByPage"])
        XCTAssertEqual(second, .moved(actionName: "AXScrollUpByPage", position: ScrollPositionReport(axis: .vertical, before: 0.1, after: 0.72), verified: true, detectedInverted: true))
    }

    func testTallViewSmallScrollDeltaMovesWithoutFalseNoOp() throws {
        let ax = FakeScrollAX(value: 0.9998, step: 0.0001, inverted: false)
        let outcome = try ScrollDelivery.performPageScroll(scrollArea: "log", direction: .down, pageCount: 1, knownInverted: false, ax: ax)
        XCTAssertEqual(ax.performed, ["AXScrollDownByPage"])
        XCTAssertEqual(outcome, .moved(actionName: "AXScrollDownByPage", position: ScrollPositionReport(axis: .vertical, before: 0.9998, after: 0.9999), verified: true, detectedInverted: false))
    }

    func testMissingScrollBarRequiresDirectElementOptIn() throws {
        let ancestor = FakeScrollAX(value: nil)
        let blocked = try ScrollDelivery.performPageScroll(scrollArea: "ancestor", direction: .down, pageCount: 1, knownInverted: false, ax: ancestor)
        XCTAssertEqual(ancestor.performed, [])
        XCTAssertEqual(blocked, .unsupported)

        let direct = FakeScrollAX(value: nil)
        let allowed = try ScrollDelivery.performPageScroll(scrollArea: "direct", direction: .down, pageCount: 1, knownInverted: false, allowUnverifiedAction: true, ax: direct)
        XCTAssertEqual(direct.performed, ["AXScrollDownByPage"])
        XCTAssertEqual(allowed, .moved(actionName: "AXScrollDownByPage", position: nil, verified: false, detectedInverted: nil))
    }

    func testUnreadablePostActionScrollBarIsIndeterminateNotNoEffect() throws {
        let ax = FakeScrollAX(value: 0.2)
        ax.scriptedReadings = [nil]
        let pageOutcome = try ScrollDelivery.performPageScroll(scrollArea: "chat", direction: .down, pageCount: 2, knownInverted: false, ax: ax)
        XCTAssertEqual(ax.performed, ["AXScrollDownByPage"])
        XCTAssertEqual(pageOutcome, .moved(actionName: "AXScrollDownByPage", position: nil, verified: false, detectedInverted: nil))

        let pointerOutcome = ScrollDelivery.classifyPointerScroll(
            before: ScrollBarReading(value: 0.2),
            after: nil,
            direction: .down,
            crossedWebArea: false
        )
        XCTAssertEqual(pointerOutcome, .indeterminate)
    }

    func testAdditionalPageReversalAndReadLossClassifyFinalObservation() throws {
        let reversed = FakeScrollAX(value: 0.2)
        reversed.scriptedReadings = [0.5, 0.1]
        let wrong = try ScrollDelivery.performPageScroll(scrollArea: "chat", direction: .down, pageCount: 2, knownInverted: false, ax: reversed)
        XCTAssertEqual(reversed.performed, ["AXScrollDownByPage", "AXScrollDownByPage"])
        XCTAssertEqual(wrong, .wrongDirection(actionName: "AXScrollDownByPage", position: ScrollPositionReport(axis: .vertical, before: 0.2, after: 0.1)))

        let netZero = FakeScrollAX(value: 0.2)
        netZero.scriptedReadings = [0.5, 0.2]
        let returned = try ScrollDelivery.performPageScroll(scrollArea: "chat", direction: .down, pageCount: 2, knownInverted: false, ax: netZero)
        XCTAssertEqual(netZero.performed, ["AXScrollDownByPage", "AXScrollDownByPage"])
        XCTAssertEqual(returned, .moved(actionName: "AXScrollDownByPage", position: ScrollPositionReport(axis: .vertical, before: 0.2, after: 0.2), verified: false, detectedInverted: nil))

        let lost = FakeScrollAX(value: 0.2)
        lost.scriptedReadings = [0.5, nil]
        let indeterminate = try ScrollDelivery.performPageScroll(scrollArea: "chat", direction: .down, pageCount: 2, knownInverted: false, ax: lost)
        XCTAssertEqual(lost.performed, ["AXScrollDownByPage", "AXScrollDownByPage"])
        XCTAssertEqual(indeterminate, .moved(actionName: "AXScrollDownByPage", position: nil, verified: false, detectedInverted: nil))
    }
}
