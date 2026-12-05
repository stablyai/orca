@testable import OrcaComputerUseMacOSCore
import XCTest

final class AgentPeerSigningPolicyTests: XCTestCase {
    func testReleaseSignedHelperRequiresItsOwnTeam() {
        XCTAssertEqual(
            AgentPeerSigningPolicy.requiredPeerTeamIdentifier(
                helperTeamIdentifier: "6CX3WHS9HZ",
                helperHasHardenedRuntime: true
            ),
            "6CX3WHS9HZ"
        )
    }

    func testDevHelperSignedWithALocalIdentityKeepsBundleIdMatching() {
        // Why: `pnpm dev` signs the helper with a local identity but runs an ad-hoc Electron peer.
        XCTAssertNil(
            AgentPeerSigningPolicy.requiredPeerTeamIdentifier(
                helperTeamIdentifier: "69CPZ5VT3L",
                helperHasHardenedRuntime: false
            )
        )
    }

    func testAdHocHelperKeepsBundleIdMatching() {
        XCTAssertNil(
            AgentPeerSigningPolicy.requiredPeerTeamIdentifier(
                helperTeamIdentifier: nil,
                helperHasHardenedRuntime: false
            )
        )
        XCTAssertNil(
            AgentPeerSigningPolicy.requiredPeerTeamIdentifier(
                helperTeamIdentifier: "",
                helperHasHardenedRuntime: true
            )
        )
    }
}
