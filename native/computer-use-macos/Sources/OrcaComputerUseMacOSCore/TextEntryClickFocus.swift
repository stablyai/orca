import Foundation

package protocol TextEntryClickAccessibility {
    associatedtype Element
    func focusedElementIs(_ element: Element) -> Bool?
    func setFocused(_ element: Element) throws -> Bool
    func valueLength(of element: Element) throws -> Int?
    func selectedTextRange(_ element: Element) -> CFRange?
    func collapseSelectionToEnd(_ element: Element, length: Int) -> Bool
}

package enum TextEntryClickFocus {
    package enum Route {
        case standard
        case focused
        case pointer
    }

    private static let roles: Set<String> = ["AXTextField", "AXSearchField", "AXComboBox", "AXTextArea"]

    /// A pressless native entry must never reach AXConfirm or AXOpen, even if focus fails (#67077).
    package static func route<AX: TextEntryClickAccessibility>(
        _ element: AX.Element, role: String, actions: [String], inWebArea: Bool, ax: AX
    ) -> Route {
        guard !inWebArea, roles.contains(role),
              !actions.contains(where: { $0.caseInsensitiveCompare("AXPress") == .orderedSame })
        else { return .standard }
        do {
            var existingSelection: CFRange?
            if ax.focusedElementIs(element) == true {
                // A blocked pointer fallback can leave the entire value selected on retry.
                guard let range = ax.selectedTextRange(element) else {
                    return try ax.valueLength(of: element) == 0 ? .focused : .pointer
                }
                if range.length == 0 || range.location > 0 { return .focused }
                existingSelection = range
            } else {
                guard try ax.setFocused(element), ax.focusedElementIs(element) == true else { return .pointer }
            }
            guard let length = try ax.valueLength(of: element) else {
                return (existingSelection ?? ax.selectedTextRange(element))?.length == 0 ? .focused : .pointer
            }
            if let existingSelection, existingSelection.length < length { return .focused }
            if length > 0 {
                guard ax.collapseSelectionToEnd(element, length: length),
                      let caret = ax.selectedTextRange(element), caret.location == length, caret.length == 0
                else { return .pointer }
            }
            return .focused
        } catch {
            // An unanswered focus write may land, but it did not send a press or a pointer click.
            return .pointer
        }
    }
}
