import Foundation

public enum ScrollDirection: String, Sendable {
    case up, down, left, right

    public enum Axis: String, Sendable {
        case vertical, horizontal
    }

    public var axis: Axis {
        self == .up || self == .down ? .vertical : .horizontal
    }

    /// Expected sign of the scroll bar AXValue delta (0 = top/left, 1 = bottom/right).
    public var expectedSign: Double {
        self == .down || self == .right ? 1 : -1
    }

    public var opposite: ScrollDirection {
        switch self {
        case .up: return .down
        case .down: return .up
        case .left: return .right
        case .right: return .left
        }
    }

    public var pageAction: String {
        switch self {
        case .up: return "AXScrollUpByPage"
        case .down: return "AXScrollDownByPage"
        case .left: return "AXScrollLeftByPage"
        case .right: return "AXScrollRightByPage"
        }
    }
}

public struct ScrollBarReading: Equatable, Sendable {
    public let value: Double
    public let minValue: Double
    public let maxValue: Double

    public init(value: Double, minValue: Double = 0, maxValue: Double = 1) {
        self.value = value
        self.minValue = minValue
        self.maxValue = maxValue
    }

    public var span: Double { maxValue - minValue }

    public func tolerance(fraction: Double = 1e-6) -> Double {
        max(span * fraction, 1e-9)
    }

    public func isAtTargetBoundary(for direction: ScrollDirection) -> Bool {
        guard span > 0 else { return true }
        let eps = tolerance()
        return direction.expectedSign > 0 ? value >= maxValue - eps : value <= minValue + eps
    }

    public func isAtOppositeBoundary(for direction: ScrollDirection) -> Bool {
        isAtTargetBoundary(for: direction.opposite)
    }
}

public struct ScrollPositionReport: Equatable, Sendable {
    public let axis: ScrollDirection.Axis
    public let before: Double
    public let after: Double

    public init(axis: ScrollDirection.Axis, before: Double, after: Double) {
        self.axis = axis
        self.before = before
        self.after = after
    }
}

public enum ScrollBarDelta: Equatable, Sendable {
    case expected, opposite, unchanged
}

public protocol ScrollDeliveryAccessibility {
    associatedtype Element
    func availableActions(of element: Element) -> [String]
    func scrollBarReading(of element: Element, axis: ScrollDirection.Axis) -> ScrollBarReading?
    func runAction(_ action: String, on element: Element) throws -> Bool
    func waitForScrollBarChange(of element: Element, axis: ScrollDirection.Axis, from previous: Double, tolerance: Double) -> ScrollBarReading?
}

/// Why: some macOS apps invert AXScroll*ByPage actions, so verify scroll bar AXValue direction (#56322).
public enum ScrollDelivery {
    public enum PageOutcome: Equatable, Sendable {
        case moved(actionName: String, position: ScrollPositionReport?, verified: Bool, detectedInverted: Bool?)
        case atBoundary(actionName: String, position: ScrollPositionReport)
        case noNetChange(actionName: String, position: ScrollPositionReport)
        case wrongDirection(actionName: String, position: ScrollPositionReport)
        case noEffect(actionName: String, position: ScrollPositionReport)
        case unsupported
    }

    public enum PointerObservation: Equatable, Sendable {
        case verified(ScrollPositionReport)
        case wrongDirection(ScrollPositionReport)
        case unchangedNative(ScrollPositionReport, atBoundary: Bool)
        case unchangedWeb(ScrollPositionReport)
        case indeterminate
    }

    public static func classifyDelta(before: Double, after: Double, direction: ScrollDirection, tolerance: Double) -> ScrollBarDelta {
        let signed = (after - before) * direction.expectedSign
        if signed > tolerance { return .expected }
        if signed < -tolerance { return .opposite }
        return .unchanged
    }

    public static func classifyPointerScroll(
        before: ScrollBarReading,
        after: ScrollBarReading?,
        direction: ScrollDirection,
        crossedWebArea: Bool
    ) -> PointerObservation {
        guard let after else { return .indeterminate }
        let position = ScrollPositionReport(axis: direction.axis, before: before.value, after: after.value)
        switch classifyDelta(before: before.value, after: after.value, direction: direction, tolerance: before.tolerance()) {
        case .expected: return .verified(position)
        case .opposite: return .wrongDirection(position)
        case .unchanged:
            return crossedWebArea
                ? .unchangedWeb(position)
                : .unchangedNative(position, atBoundary: before.isAtTargetBoundary(for: direction))
        }
    }

    public static func performPageScroll<AX: ScrollDeliveryAccessibility>(
        scrollArea: AX.Element,
        direction: ScrollDirection,
        pageCount: Int,
        knownInverted: Bool,
        allowUnverifiedAction: Bool = false,
        ax: AX
    ) throws -> PageOutcome {
        let count = max(1, pageCount)
        let availableActions = ax.availableActions(of: scrollArea)
        let useInverted = knownInverted && availableActions.contains(direction.opposite.pageAction)
        let primaryDirection = useInverted ? direction.opposite : direction
        let primaryAction = primaryDirection.pageAction
        let alternateAction = primaryDirection.opposite.pageAction

        guard let before = ax.scrollBarReading(of: scrollArea, axis: direction.axis) else {
            guard allowUnverifiedAction, availableActions.contains(direction.pageAction) else { return .unsupported }
            var performed = false
            for _ in 0..<count {
                guard try ax.runAction(direction.pageAction, on: scrollArea) else { break }
                performed = true
            }
            guard performed else { return .unsupported }
            return .moved(actionName: direction.pageAction, position: nil, verified: false, detectedInverted: nil)
        }

        guard availableActions.contains(primaryAction) else { return .unsupported }
        if before.isAtTargetBoundary(for: direction) {
            return .atBoundary(actionName: primaryAction, position: ScrollPositionReport(axis: direction.axis, before: before.value, after: before.value))
        }

        let eps = before.tolerance()
        guard try ax.runAction(primaryAction, on: scrollArea) else { return .unsupported }
        guard let afterFirst = ax.waitForScrollBarChange(of: scrollArea, axis: direction.axis, from: before.value, tolerance: eps) else {
            return .moved(actionName: primaryAction, position: nil, verified: false, detectedInverted: nil)
        }

        switch classifyDelta(before: before.value, after: afterFirst.value, direction: direction, tolerance: eps) {
        case .expected:
            return try finishPageScroll(
                scrollArea: scrollArea,
                action: primaryAction,
                direction: direction,
                remaining: count - 1,
                before: before,
                current: afterFirst,
                detectedInverted: useInverted,
                ax: ax
            )

        case .opposite:
            // Why: some AppKit scroll views invert AXScrollDownByPage/AXScrollUpByPage; undo and step with the opposite action.
            guard availableActions.contains(alternateAction), try ax.runAction(alternateAction, on: scrollArea) else {
                return .wrongDirection(actionName: primaryAction, position: ScrollPositionReport(axis: direction.axis, before: before.value, after: afterFirst.value))
            }
            guard let afterUndo = ax.waitForScrollBarChange(of: scrollArea, axis: direction.axis, from: afterFirst.value, tolerance: eps) else {
                return .moved(actionName: alternateAction, position: nil, verified: false, detectedInverted: nil)
            }
            guard classifyDelta(before: afterFirst.value, after: afterUndo.value, direction: direction, tolerance: eps) == .expected else {
                return .wrongDirection(actionName: primaryAction, position: ScrollPositionReport(axis: direction.axis, before: before.value, after: afterUndo.value))
            }
            let undoOvershotStart = classifyDelta(before: before.value, after: afterUndo.value, direction: direction, tolerance: eps) == .expected
            let remaining = undoOvershotStart ? count - 1 : count
            return try finishPageScroll(
                scrollArea: scrollArea,
                action: alternateAction,
                direction: direction,
                remaining: remaining,
                before: before,
                current: afterUndo,
                detectedInverted: !useInverted,
                ax: ax
            )

        case .unchanged:
            // Why: at the opposite boundary, an inverted primary action is a no-op and probing the alternate cannot move backwards.
            if before.isAtOppositeBoundary(for: direction),
               availableActions.contains(alternateAction),
               try ax.runAction(alternateAction, on: scrollArea) {
                guard let afterProbe = ax.waitForScrollBarChange(of: scrollArea, axis: direction.axis, from: before.value, tolerance: eps) else {
                    return .moved(actionName: alternateAction, position: nil, verified: false, detectedInverted: nil)
                }
                switch classifyDelta(before: before.value, after: afterProbe.value, direction: direction, tolerance: eps) {
                case .expected:
                    return try finishPageScroll(
                        scrollArea: scrollArea,
                        action: alternateAction,
                        direction: direction,
                        remaining: count - 1,
                        before: before,
                        current: afterProbe,
                        detectedInverted: !useInverted,
                        ax: ax
                    )
                case .opposite:
                    return .wrongDirection(actionName: alternateAction, position: ScrollPositionReport(axis: direction.axis, before: before.value, after: afterProbe.value))
                case .unchanged:
                    break
                }
            }
            return .noEffect(actionName: primaryAction, position: ScrollPositionReport(axis: direction.axis, before: before.value, after: afterFirst.value))
        }
    }

    private static func finishPageScroll<AX: ScrollDeliveryAccessibility>(
        scrollArea: AX.Element,
        action: String,
        direction: ScrollDirection,
        remaining: Int,
        before: ScrollBarReading,
        current: ScrollBarReading,
        detectedInverted: Bool,
        ax: AX
    ) throws -> PageOutcome {
        guard let final = try runAdditionalPages(
            scrollArea: scrollArea,
            action: action,
            direction: direction,
            remaining: remaining,
            current: current,
            ax: ax
        ) else {
            return .moved(actionName: action, position: nil, verified: false, detectedInverted: nil)
        }
        let report = ScrollPositionReport(axis: direction.axis, before: before.value, after: final.value)
        switch classifyDelta(before: before.value, after: final.value, direction: direction, tolerance: before.tolerance()) {
        case .expected:
            return .moved(actionName: action, position: report, verified: true, detectedInverted: detectedInverted)
        case .opposite:
            return .wrongDirection(actionName: action, position: report)
        case .unchanged:
            // Why: page actions moved the view then returned to start, so report suspected_noop without wheel fallback.
            return .noNetChange(actionName: action, position: report)
        }
    }

    private static func runAdditionalPages<AX: ScrollDeliveryAccessibility>(
        scrollArea: AX.Element,
        action: String,
        direction: ScrollDirection,
        remaining: Int,
        current initial: ScrollBarReading,
        ax: AX
    ) throws -> ScrollBarReading? {
        var current = initial
        guard remaining > 0 else { return current }
        for _ in 0..<remaining {
            if current.isAtTargetBoundary(for: direction) { break }
            let eps = current.tolerance()
            guard try ax.runAction(action, on: scrollArea) else { break }
            guard let next = ax.waitForScrollBarChange(of: scrollArea, axis: direction.axis, from: current.value, tolerance: eps) else {
                return nil
            }
            let step = classifyDelta(before: current.value, after: next.value, direction: direction, tolerance: eps)
            current = next
            guard step == .expected else { break }
        }
        return current
    }
}
