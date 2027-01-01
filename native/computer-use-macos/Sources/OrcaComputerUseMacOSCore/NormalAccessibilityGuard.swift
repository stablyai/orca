import ApplicationServices

public enum NormalAccessibilityGuard {
    public static func requireReadable(_ error: AXError, required: Bool) throws -> Bool {
        if error == .success { return true }
        if !required && (error == .attributeUnsupported || error == .noValue) { return false }
        throw PrivilegedCUAError.approvalRequired
    }

    public static func read(_ element: AXUIElement, attribute: String, required: Bool = false) throws -> CFTypeRef? {
        var value: CFTypeRef?
        let status = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
        guard try requireReadable(status, required: required) else { return nil }
        guard let value else {
            if required { throw PrivilegedCUAError.approvalRequired }
            return nil
        }
        return value
    }

    public static func string(_ element: AXUIElement, attribute: String, required: Bool = false) throws -> String? {
        guard let value = try read(element, attribute: attribute, required: required) else { return nil }
        guard CFGetTypeID(value) == CFStringGetTypeID() else { throw PrivilegedCUAError.approvalRequired }
        return value as? String
    }

    public static func elements(_ element: AXUIElement, attribute: String, required: Bool = false) throws -> [AXUIElement] {
        guard let value = try read(element, attribute: attribute, required: required) else { return [] }
        guard CFGetTypeID(value) == CFArrayGetTypeID(), let elements = value as? [AXUIElement] else { throw PrivilegedCUAError.approvalRequired }
        guard elements.allSatisfy({ CFGetTypeID($0) == AXUIElementGetTypeID() }) else { throw PrivilegedCUAError.approvalRequired }
        return elements
    }

    public static func element(_ element: AXUIElement, attribute: String) throws -> AXUIElement? {
        guard let value = try read(element, attribute: attribute) else { return nil }
        guard CFGetTypeID(value) == AXUIElementGetTypeID() else { throw PrivilegedCUAError.approvalRequired }
        return (value as! AXUIElement)
    }
}
