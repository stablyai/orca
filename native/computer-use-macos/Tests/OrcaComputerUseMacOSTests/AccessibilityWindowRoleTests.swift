import CoreGraphics
@testable import OrcaComputerUseMacOSCore
import XCTest

final class AccessibilityWindowRoleTests: XCTestCase {
    private func isWindow(_ role: String?, _ subrole: String?) -> Bool {
        AccessibilityWindowRole.isWindow(role: role, subrole: { subrole })
    }

    func testOnlyWindowSubrolesQualifyLayoutAreas() {
        for subrole in ["AXDialog", "AXFloatingWindow", "AXStandardWindow", "AXSystemDialog", "AXSystemFloatingWindow"] {
            XCTAssertTrue(isWindow("AXLayoutArea", subrole), subrole)
        }
        for subrole in [nil, "", "AXUnknown", "AXContentList"] {
            XCTAssertFalse(isWindow("AXLayoutArea", subrole))
        }
        for role in ["AXGroup", "AXScrollArea", "AXApplication", nil] {
            XCTAssertFalse(isWindow(role, "AXDialog"))
        }
    }

    func testOnlyLayoutAreasReadTheSubrole() {
        func unexpectedRead() -> String? {
            XCTFail("Unexpected AXSubrole read")
            return nil
        }
        XCTAssertTrue(AccessibilityWindowRole.isWindow(role: "AXWindow", subrole: unexpectedRead))
        XCTAssertFalse(AccessibilityWindowRole.isWindow(role: "AXGroup", subrole: unexpectedRead))
    }

    func testNonModalFloatingWindowDoesNotCoverProjectButton() throws {
        let result = try WindowTree(hit: .palette).buttonTarget()
        guard case .ready = result else { return XCTFail("Expected a ready button, got \(result)") }
    }

    func testModalDialogAndSiblingCanvasCoverProjectButton() throws {
        for hit in [WindowTree.Node.modal, .canvas] {
            let result = try WindowTree(hit: hit).buttonTarget()
            guard case let .covered(by: cover) = result else { return XCTFail("Expected cover by \(hit), got \(result)") }
            XCTAssertEqual(cover, hit)
        }
    }
}

private struct WindowTree: ElementActionabilityAccessibility {
    enum Node { case app, project, button, palette, modal, canvas }
    let hit: Node

    func buttonTarget() throws -> ElementActionability.PointerTarget<Node> {
        try ElementActionability.pointerTarget(.button, windowFrame: CGRect(x: 0, y: 0, width: 400, height: 300), ax: self)
    }

    func role(of element: Node) -> String? {
        switch element {
        case .app: "AXApplication"
        case .button: "AXButton"
        default: "AXLayoutArea"
        }
    }

    func subrole(of element: Node) -> String? {
        switch element {
        case .project, .modal: "AXDialog"
        case .palette: "AXFloatingWindow"
        default: nil
        }
    }

    func parent(of element: Node) -> Node? {
        switch element {
        case .button, .canvas: .project
        case .project, .palette, .modal: .app
        case .app: nil
        }
    }

    func isEnabled(_ element: Node) -> Bool? { true }
    func frame(of element: Node) -> CGRect? { CGRect(x: 10, y: 10, width: 80, height: 20) }
    func isSame(_ lhs: Node, _ rhs: Node) -> Bool { lhs == rhs }
    func isModal(_ window: Node) -> Bool { window == .modal }
    func element(at point: CGPoint) -> Node? { hit }
    func scrollToVisible(_ element: Node) -> Bool { false }
    func waitBeforeRetry() -> Bool { false }
}
