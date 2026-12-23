/// The accessibility reads a toggle click needs, so the readback policy runs against a fake tree in tests.
public protocol ToggleClickAccessibility {
    associatedtype Element
    func role(of element: Element) -> String?
    /// AXValue as a number: 0 off, 1 on, 2 mixed; nil when the element publishes none.
    func toggleValue(of element: Element) -> Int?
}

/// AXPress answers success whether or not the control changed. For a checkbox, switch, radio button or
/// disclosure triangle, its value reading back changed is what makes the press count.
public enum ToggleClickReadback {
    // Why: a switch is an AXCheckBox with the AXSwitch subrole.
    static let toggleRoles: Set<String> = ["AXCheckBox", "AXRadioButton", "AXDisclosureTriangle"]

    /// The value a press should change, or nil when reading it back afterwards would prove nothing.
    public static func valueBeforePress<AX: ToggleClickAccessibility>(_ element: AX.Element, ax: AX) -> Int? {
        guard let role = ax.role(of: element), toggleRoles.contains(role),
              let value = ax.toggleValue(of: element)
        else {
            return nil
        }
        // Why: pressing a selected radio button leaves it selected.
        return role == "AXRadioButton" && value != 0 ? nil : value
    }

    /// Call once the app has had a moment to apply the press: SwiftUI applies it a few milliseconds later.
    public static func changed<AX: ToggleClickAccessibility>(_ element: AX.Element, from before: Int, ax: AX) -> Bool {
        ax.toggleValue(of: element).map { $0 != before } ?? false
    }
}
