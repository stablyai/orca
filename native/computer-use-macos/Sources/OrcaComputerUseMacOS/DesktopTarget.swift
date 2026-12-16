import AppKit
import ApplicationServices
import OrcaComputerUseMacOSCore

struct DesktopTarget {
    let windowID: CGWindowID
    let pid: pid_t
    let bounds: CGRect
    let element: AXUIElement
    let window: AXUIElement

    // Use the target app's AX hit test: the system-wide one would find our own overlay.
    static func hit(_ point: CGPoint, covering selection: CGRect? = nil) -> DesktopTarget? {
        guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
            as? [[String: Any]] else { return nil }
        for info in windows {
            guard let pid = info[kCGWindowOwnerPID as String] as? pid_t, pid != getpid(),
                  let raw = info[kCGWindowBounds as String] as? NSDictionary,
                  let bounds = CGRect(dictionaryRepresentation: raw),
                  selection.map({ bounds.intersects($0) }) ?? bounds.contains(point) else { continue }
            guard bounds.contains(point), selection.map(bounds.contains) ?? true,
                  let id = info[kCGWindowNumber as String] as? CGWindowID,
                  let bundle = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier,
                  !blockedBundleIds.contains(bundle), !["com.apple.Passwords", "com.apple.keychainaccess",
                    "com.apple.SecurityAgent", "com.apple.loginwindow"].contains(bundle),
                  let sharing = info[kCGWindowSharingState as String] as? Int, sharing != 0 else { return nil }
            let app = AXUIElementCreateApplication(pid)
            var found: AXUIElement?
            var elementPID: pid_t = 0
            guard AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &found) == .success,
                  let element = found, AXUIElementGetPid(element, &elementPID) == .success, elementPID == pid,
                  let window = copyElement(element, kAXWindowAttribute as String),
                  let frame = absoluteFrame(window), frame.contains(point),
                  selection.map(frame.contains) ?? true else { return nil }
            return DesktopTarget(windowID: id, pid: pid, bounds: bounds, element: element, window: window)
        }
        return nil
    }

    var highlight: CGRect? {
        guard let rect = absoluteFrame(element), bounds.contains(rect),
              !AXSnapshotReader().isSecureTextElement(element) else { return nil }
        return rect
    }

    // Never ask an editable control for its entire value or a container for descendant text.
    var label: String? {
        let reader = AXSnapshotReader()
        guard !reader.isSecureTextElement(element),
              let role = reader.stringAttribute(element, kAXRoleAttribute as String) else { return nil }
        let text: String?
        switch role {
        case "AXStaticText": text = reader.stringAttribute(element, kAXValueAttribute as String)
        case "AXButton", "AXLink": text = reader.stringAttribute(element, kAXTitleAttribute as String)
        default: return nil
        }
        guard let text, text.utf16.count <= 65536 else { return nil }
        return text
    }

    // A password field can be wholly inside the rectangle without touching any of its corners.
    func allows(_ rect: CGRect) -> Bool {
        let reader = AXSnapshotReader()
        var remaining = 1500
        func safe(_ node: AXUIElement, depth: Int) -> Bool {
            remaining -= 1
            guard remaining >= 0, depth < 64, !reader.appStoppedResponding else { return false }
            if let frame = absoluteFrame(node), !frame.isEmpty, !frame.intersects(rect) { return true }
            guard reader.stringAttribute(node, kAXRoleAttribute as String) != nil,
                  !reader.isSecureTextElement(node) else { return false }
            var children: CFTypeRef?
            switch AXUIElementCopyAttributeValue(node, kAXChildrenAttribute as CFString, &children) {
            case .noValue, .attributeUnsupported: return true
            case .success:
                guard let nodes = children as? [AXUIElement], nodes.count <= remaining else { return false }
                return nodes.allSatisfy { safe($0, depth: depth + 1) }
            default: return false
            }
        }
        return safe(window, depth: 0) && !reader.appStoppedResponding && !reader.isSecureTextElement(element)
    }
}
