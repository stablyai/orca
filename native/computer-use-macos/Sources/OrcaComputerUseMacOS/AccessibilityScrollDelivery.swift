import ApplicationServices
import Foundation
import OrcaComputerUseMacOSCore

struct ScrollTarget {
    let scrollArea: AXUIElement
    let crossedWebArea: Bool
    let isDirectElement: Bool
}

func enclosingScrollTarget(
    from start: AXUIElement,
    direction: ScrollDirection,
    allowDirectUnverified: Bool = false,
    ax: AccessibilityScrollDelivery
) -> ScrollTarget? {
    var current: AXUIElement? = start
    var crossedWebArea = false
    var selected: (scrollArea: AXUIElement, isDirectElement: Bool)?
    var fallbackScrollArea: (scrollArea: AXUIElement, isDirectElement: Bool)?
    for depth in 0..<64 {
        guard !ax.unanswered, let node = current else { break }
        let role = ax.stringAttribute(node, kAXRoleAttribute as String)
        if role == "AXWebArea" {
            crossedWebArea = true
            if selected != nil { break }
        }
        if selected == nil {
            let isDirectElement = depth == 0
            let nodeActions = ax.availableActions(of: node)
            let hasDirectPageAction = allowDirectUnverified && isDirectElement && nodeActions.contains(direction.pageAction)
            let hasPageAction = nodeActions.contains(direction.pageAction) || nodeActions.contains(direction.opposite.pageAction)
            if role == "AXScrollArea" {
                if hasDirectPageAction || ax.scrollBarElement(of: node, axis: direction.axis) != nil {
                    selected = (scrollArea: node, isDirectElement: isDirectElement)
                    if crossedWebArea { break }
                } else if fallbackScrollArea == nil {
                    fallbackScrollArea = (scrollArea: node, isDirectElement: isDirectElement)
                }
            } else if hasDirectPageAction || (hasPageAction && ax.scrollBarElement(of: node, axis: direction.axis) != nil) {
                selected = (scrollArea: node, isDirectElement: isDirectElement)
                if crossedWebArea { break }
            }
        }
        if AccessibilityWindowRole.isWindow(
            role: role,
            subrole: { ax.stringAttribute(node, kAXSubroleAttribute as String) }
        ) || role == "AXApplication" {
            break
        }
        current = ax.copyElement(node, kAXParentAttribute as String)
    }
    guard let chosen = selected ?? fallbackScrollArea else { return nil }
    return ScrollTarget(scrollArea: chosen.scrollArea, crossedWebArea: crossedWebArea, isDirectElement: chosen.isDirectElement)
}

/// Once the app stops answering, later reads return nothing at once so a hung app costs one timeout, not dozens.
final class AccessibilityScrollDelivery: ScrollDeliveryAccessibility {
    private(set) var unanswered = false

    func availableActions(of element: AXUIElement) -> [String] {
        guard !unanswered else { return [] }
        var value: CFArray?
        let start = CFAbsoluteTimeGetCurrent()
        let result = AXUIElementCopyActionNames(element, &value)
        unanswered = AccessibilityMessaging.timedOut(result, since: start)
        guard result == .success, let value else { return [] }
        return value as? [String] ?? []
    }

    func scrollBarElement(of scrollArea: AXUIElement, axis: ScrollDirection.Axis) -> AXUIElement? {
        let attribute = axis == .vertical ? "AXVerticalScrollBar" : "AXHorizontalScrollBar"
        if let bar = copyElement(scrollArea, attribute) {
            return bar
        }
        guard !unanswered, let children = copyArray(scrollArea, kAXChildrenAttribute as String) else {
            return nil
        }
        let expectedOrientation = axis == .vertical ? "AXVerticalOrientation" : "AXHorizontalOrientation"
        for child in children {
            guard !unanswered else { return nil }
            guard stringAttribute(child, kAXRoleAttribute as String) == "AXScrollBar" else { continue }
            if let orientation = stringAttribute(child, "AXOrientation") {
                if orientation == expectedOrientation {
                    return child
                }
                continue
            }
            if let frame = absoluteFrame(child), !frame.isEmpty, (frame.height >= frame.width) == (axis == .vertical) {
                return child
            }
        }
        return nil
    }

    func scrollBarReading(of element: AXUIElement, axis: ScrollDirection.Axis) -> ScrollBarReading? {
        guard let bar = scrollBarElement(of: element, axis: axis),
              let value = numberAttribute(bar, kAXValueAttribute as String)?.doubleValue,
              value.isFinite
        else {
            return nil
        }
        let minValue = numberAttribute(bar, "AXMinValue")?.doubleValue
        let maxValue = numberAttribute(bar, "AXMaxValue")?.doubleValue
        guard !unanswered else { return nil }
        let resolvedMin = (minValue?.isFinite == true) ? minValue! : 0
        let resolvedMax = (maxValue?.isFinite == true) ? maxValue! : 1
        guard resolvedMax > resolvedMin, (resolvedMin...resolvedMax).contains(value) else { return nil }
        return ScrollBarReading(value: value, minValue: resolvedMin, maxValue: resolvedMax)
    }

    func runAction(_ action: String, on element: AXUIElement) throws -> Bool {
        guard !unanswered else { return false }
        return try performAction(element, action)
    }

    func waitForScrollBarChange(
        of element: AXUIElement,
        axis: ScrollDirection.Axis,
        from previous: Double,
        tolerance: Double
    ) -> ScrollBarReading? {
        var latest: ScrollBarReading?
        var lastChanged: Double?
        let deadline = CFAbsoluteTimeGetCurrent() + 0.25
        _ = PermissionTrustSettling.settle(timeoutMs: 200, intervalMs: 25) {
            guard !unanswered, CFAbsoluteTimeGetCurrent() < deadline else { return true }
            guard let reading = scrollBarReading(of: element, axis: axis) else {
                latest = nil
                return true
            }
            latest = reading
            if abs(reading.value - previous) > tolerance {
                if let settled = lastChanged, abs(reading.value - settled) <= tolerance {
                    return true
                }
                lastChanged = reading.value
            }
            return false
        }
        return latest
    }

    func stringAttribute(_ element: AXUIElement, _ attribute: String) -> String? {
        guard let value = read(element, attribute),
              CFGetTypeID(value) == CFStringGetTypeID(),
              let string = value as? String
        else {
            return nil
        }
        let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    func copyElement(_ element: AXUIElement, _ attribute: String) -> AXUIElement? {
        guard let value = read(element, attribute), CFGetTypeID(value) == AXUIElementGetTypeID() else {
            return nil
        }
        return (value as! AXUIElement)
    }

    private func copyArray(_ element: AXUIElement, _ attribute: String) -> [AXUIElement]? {
        read(element, attribute) as? [AXUIElement]
    }

    private func numberAttribute(_ element: AXUIElement, _ attribute: String) -> NSNumber? {
        read(element, attribute) as? NSNumber
    }

    private func absoluteFrame(_ element: AXUIElement) -> CGRect? {
        var point = CGPoint.zero
        var size = CGSize.zero
        guard let position = read(element, kAXPositionAttribute as String),
              let extent = read(element, kAXSizeAttribute as String),
              CFGetTypeID(position) == AXValueGetTypeID(),
              CFGetTypeID(extent) == AXValueGetTypeID(),
              AXValueGetValue(position as! AXValue, .cgPoint, &point),
              AXValueGetValue(extent as! AXValue, .cgSize, &size)
        else {
            return nil
        }
        return CGRect(origin: point, size: size)
    }

    private func read(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
        guard !unanswered else { return nil }
        var value: CFTypeRef?
        let start = CFAbsoluteTimeGetCurrent()
        let result = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
        unanswered = AccessibilityMessaging.timedOut(result, since: start)
        return result == .success ? value : nil
    }
}
