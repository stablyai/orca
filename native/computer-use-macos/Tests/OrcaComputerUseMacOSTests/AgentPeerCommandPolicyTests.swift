@testable import OrcaComputerUseMacOSCore
import Security
import XCTest

final class AgentPeerCommandPolicyTests: XCTestCase {
    private let runtime = "/Applications/Orca.app/Contents/Resources/runtime/bun-aot/Orca Agents.app"
        + "/Contents/MacOS/Orca Agents"

    private func isBunSidecar(_ arguments: [String], executablePath: String? = nil) -> Bool {
        AgentPeerCommandPolicy.isBunSidecar(
            executablePath: executablePath ?? runtime,
            arguments: arguments
        )
    }

    private func procArgs(argc: Int32, _ tail: String) -> [UInt8] {
        withUnsafeBytes(of: argc) { Array($0) } + Array(tail.utf8)
    }

    func testBunSidecarMatchesOnlyItsExactArguments() {
        XCTAssertTrue(isBunSidecar([runtime, "--orca-internal-child", "computer-sidecar"]))

        XCTAssertFalse(isBunSidecar([runtime, "--orca-internal-child", "run-script", "computer-sidecar"]))
        XCTAssertFalse(isBunSidecar([runtime, "--orca-internal-child", "plugin-host-entry"]))
        XCTAssertFalse(isBunSidecar([runtime, "--orca-internal-child", "computer-sidecar", "extra"]))
        XCTAssertFalse(isBunSidecar([runtime, "--orca-internal-child computer-sidecar"]))
        XCTAssertFalse(isBunSidecar([runtime, "x", "--orca-internal-child", "computer-sidecar"]))
        XCTAssertFalse(isBunSidecar(["--orca-internal-child", "computer-sidecar"]))
        XCTAssertFalse(isBunSidecar([]))
    }

    func testBunSidecarRequiresTheRuntimeExecutable() {
        let arguments = [runtime, "--orca-internal-child", "computer-sidecar"]
        XCTAssertFalse(isBunSidecar(arguments, executablePath: "/tmp/evil"))
        XCTAssertFalse(isBunSidecar(arguments, executablePath: "\(runtime)/evil"))
        for other in [
            "/Applications/Orca.app/Contents/MacOS/Orca",
            "/Applications/Orca.app/Contents/Helpers/Orca Agents.app/Contents/MacOS/Orca Agents",
            "/Applications/Orca.app/Contents/Resources/runtime/bun-aot/orca-runtime",
            "/Users/a/orca/daemon-host/macos/terminal-host-0/app.noindex/Orca Agents.app/Contents/MacOS/Orca Agents",
            "/tmp/bun-aot/Orca Agents.app/Contents/MacOS/Orca Agents"
        ] {
            XCTAssertFalse(isBunSidecar(arguments, executablePath: other), other)
        }
    }

    // A malformed requirement would make the helper refuse every Bun sidecar.
    func testBunRuntimeRequirementCompiles() {
        var requirement: SecRequirement?
        XCTAssertEqual(
            SecRequirementCreateWithString(
                AgentPeerCommandPolicy.bunRuntimeRequirement as CFString, [], &requirement
            ),
            errSecSuccess
        )
        XCTAssertNotNil(requirement)
    }

    func testElectronSidecarMatchesItsScript() {
        XCTAssertTrue(
            AgentPeerCommandPolicy.isElectronSidecar(
                command: "/Applications/Orca.app/Contents/MacOS/Orca --max-semi-space-size=4 "
                    + "/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/main/computer-sidecar.js"
            )
        )
        XCTAssertFalse(
            AgentPeerCommandPolicy.isElectronSidecar(
                command: "\(runtime) --orca-internal-child computer-sidecar"
            )
        )
    }

    func testProcArgsKeepArgumentBoundariesAndExcludeTheEnvironment() {
        XCTAssertEqual(
            AgentPeerCommandPolicy.arguments(
                procArgs: procArgs(argc: 3, "/a b/orca-runtime\0\0\0\0/a b/orca-runtime\0--x y\0\0PATH=/bin\0")
            ),
            ["/a b/orca-runtime", "--x y", ""]
        )
    }

    func testMalformedProcArgsAreRejected() {
        XCTAssertNil(AgentPeerCommandPolicy.arguments(procArgs: []))
        XCTAssertNil(AgentPeerCommandPolicy.arguments(procArgs: [3, 0, 0]))
        XCTAssertNil(AgentPeerCommandPolicy.arguments(procArgs: procArgs(argc: 0, "/a\0a\0")))
        XCTAssertNil(AgentPeerCommandPolicy.arguments(procArgs: procArgs(argc: -1, "/a\0a\0")))
        XCTAssertNil(AgentPeerCommandPolicy.arguments(procArgs: procArgs(argc: 2, "/a")))
        XCTAssertNil(AgentPeerCommandPolicy.arguments(procArgs: procArgs(argc: 2, "/a\0\0a\0")))
        XCTAssertNil(AgentPeerCommandPolicy.arguments(procArgs: procArgs(argc: 2, "/a\0\0a\0unterminated")))
        XCTAssertNil(AgentPeerCommandPolicy.arguments(procArgs: procArgs(argc: 1, "/a\0") + [0xFF, 0]))
    }
}
