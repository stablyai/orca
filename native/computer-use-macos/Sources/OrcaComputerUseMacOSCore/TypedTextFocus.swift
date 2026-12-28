/// Where text typed at the focus goes when the focused element is not a text field.
public enum TypedTextFocus {
    /// Native controls that never store typed text: keys sent while one has focus select, press or do nothing.
    /// Not windows or tables: a terminal or canvas reports its window as focused, and a spreadsheet its grid.
    static let controlRoles: Set<String> = [
        "AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXDisclosureTriangle",
        "AXSlider", "AXTabGroup", "AXList", "AXOutline", "AXToolbar",
    ]

    /// Whether text typed while an element of this role has focus goes to the control instead of into a field.
    public static func actsOnTypedKeys(role: String?) -> Bool {
        role.map(controlRoles.contains) ?? false
    }
}
