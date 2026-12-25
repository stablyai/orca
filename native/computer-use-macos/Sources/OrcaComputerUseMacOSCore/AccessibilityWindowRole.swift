import ApplicationServices

public enum AccessibilityWindowRole {
    private static let windowSubroles: Set<String> = [
        "AXStandardWindow", "AXDialog", "AXSystemDialog", "AXFloatingWindow", "AXSystemFloatingWindow"
    ]

    public static func isWindow(role: String?, subrole: () -> String?) -> Bool {
        if role == "AXWindow" { return true }
        // Premiere exposes its windows as layout areas, a role also used for inner canvases.
        guard role == "AXLayoutArea" else { return false }
        return subrole().map(windowSubroles.contains) ?? false
    }

    static func isWindow(_ element: AXUIElement, role: String?) -> Bool {
        isWindow(role: role) {
            var subrole: CFTypeRef?
            guard AXUIElementCopyAttributeValue(element, kAXSubroleAttribute as CFString, &subrole) == .success else { return nil }
            return subrole as? String
        }
    }
}
