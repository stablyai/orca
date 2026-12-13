package protocol TextEntryClickAccessibility {
    associatedtype Element
    func role(of element: Element) -> String?
    func isFocused(_ element: Element) -> Bool?
    func setFocused(_ element: Element) throws
}

package enum TextEntryClickFocus {
    private static let roles: Set<String> = ["AXTextField", "AXSearchField", "AXComboBox", "AXTextArea"]

    /// AXPress can succeed without moving keyboard focus (#67077). Keep the target for the post-click observation.
    package static func request<AX: TextEntryClickAccessibility>(_ element: AX.Element, ax: AX) throws -> AX.Element? {
        guard let role = ax.role(of: element), roles.contains(role) else { return nil }
        if ax.isFocused(element) != true { try ax.setFocused(element) }
        return element
    }

    /// A delayed press can still take focus. Report a miss only with evidence, not two unavailable reads.
    package static func missed<AX: TextEntryClickAccessibility>(_ element: AX.Element, observedFocus: Bool?, ax: AX) -> Bool {
        if observedFocus == true { return false }
        return (ax.isFocused(element) ?? observedFocus) == false
    }
}
