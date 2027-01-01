import ApplicationServices
import Foundation
import OrcaComputerUseMacOSCore

/// Once the app stops answering, later reads return nothing at once so a hung app costs one timeout, not dozens.
final class AccessibilityActionability: ElementActionabilityAccessibility {
    private let appElement: AXUIElement
    // Why: wall time, since one slow AX read can take the full 3 s messaging timeout.
    private let deadline = CFAbsoluteTimeGetCurrent() + 0.5
    private(set) var unanswered = false

    init(pid: pid_t) {
        appElement = AXUIElementCreateApplication(pid)
    }

    func isEnabled(_ element: AXUIElement) -> Bool? {
        read(element, kAXEnabledAttribute as String) as? Bool
    }

    func frame(of element: AXUIElement) -> CGRect? {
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

    func role(of element: AXUIElement) -> String? {
        read(element, kAXRoleAttribute as String) as? String
    }

    func subrole(of element: AXUIElement) -> String? {
        read(element, kAXSubroleAttribute as String) as? String
    }

    func parent(of element: AXUIElement) -> AXUIElement? {
        guard let value = read(element, kAXParentAttribute as String), CFGetTypeID(value) == AXUIElementGetTypeID() else {
            return nil
        }
        return (value as! AXUIElement)
    }

    func isSame(_ lhs: AXUIElement, _ rhs: AXUIElement) -> Bool {
        CFEqual(lhs, rhs)
    }

    func isModal(_ window: AXUIElement) -> Bool {
        read(window, kAXModalAttribute as String) as? Bool == true
    }

    /// Asks the target app itself: background input reaches it whatever other apps' windows are on top.
    func element(at point: CGPoint) -> AXUIElement? {
        guard !unanswered, Float(point.x).isFinite, Float(point.y).isFinite else { return nil }
        var found: AXUIElement?
        let start = CFAbsoluteTimeGetCurrent()
        let result = AXUIElementCopyElementAtPosition(appElement, Float(point.x), Float(point.y), &found)
        unanswered = AccessibilityMessaging.timedOut(result, since: start)
        return result == .success ? found : nil
    }

    func scrollToVisible(_ element: AXUIElement) throws -> Bool {
        try performAction(element, "AXScrollToVisible")
    }

    func waitBeforeRetry() -> Bool {
        let interval = 0.05
        guard !unanswered, CFAbsoluteTimeGetCurrent() + interval < deadline else { return false }
        Thread.sleep(forTimeInterval: interval)
        return true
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
