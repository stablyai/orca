import XCTest
@testable import OrcaComputerUseMacOSCore

final class BatchAppApprovalTests: XCTestCase {
    func testOnlyTheApprovedBundleIsAllowedWhateverItsName() {
        let approval = BatchAppApproval(approved: ["com.apple.Notes", "name:Helper"])

        XCTAssertTrue(approval.allows(bundleId: "com.apple.Notes", name: "Notes"))
        // Another app that took the approved app's name.
        XCTAssertFalse(approval.allows(bundleId: "com.example.other", name: "Notes"))
        XCTAssertFalse(approval.allows(bundleId: nil, name: "Notes"))
        XCTAssertTrue(approval.allows(bundleId: nil, name: "Helper"))
        XCTAssertFalse(approval.allows(bundleId: "com.example.helper", name: "Helper"))
    }
}
