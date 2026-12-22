import XCTest
@testable import OrcaComputerUseMacOSCore

final class BatchStepTargetsTests: XCTestCase {
    private struct FakeApp: Equatable {
        let pid: Int
        let bundleId: String
    }

    private let approved = FakeApp(pid: 100, bundleId: "com.example.fakenotes")
    private let impostor = FakeApp(pid: 200, bundleId: "com.example.impostor")
    private let approval = BatchAppApproval(approved: ["com.example.fakenotes"])

    func testAnActionReachesTheCheckedAppWhenTheNameComesToMeanAnother() throws {
        let targets = BatchStepTargets<FakeApp>()
        var answering = approved
        var lookups = 0
        // What every action's target lookup does.
        func target(_ query: String) -> FakeApp {
            targets.resolve(query) { _ in
                lookups += 1
                return answering
            }
        }

        let checked = target("FakeNotes")
        var receivedInput: [Int] = []
        try targets.hold("FakeNotes", app: checked, bundleId: checked.bundleId, name: "FakeNotes", approval: approval) {
            // Another app takes the name between the check and the action.
            answering = impostor
            receivedInput.append(target("FakeNotes").pid)
            receivedInput.append(target(" fakenotes ").pid)
        }

        XCTAssertEqual(receivedInput, [100, 100])
        XCTAssertEqual(lookups, 1)
        // The next step is checked on its own lookup.
        XCTAssertEqual(target("FakeNotes"), impostor)
    }

    func testNothingRunsOrReadsForAnAppTheUserDidNotApprove() {
        let targets = BatchStepTargets<FakeApp>()
        var ran = false

        XCTAssertThrowsError(
            try targets.hold("FakeNotes", app: impostor, bundleId: impostor.bundleId, name: "FakeNotes", approval: approval) {
                ran = true
            }
        ) { error in
            XCTAssertEqual(
                error as? BatchStepTargets<FakeApp>.NotApproved,
                .init(key: "com.example.impostor", name: "FakeNotes")
            )
        }
        XCTAssertFalse(ran)
        XCTAssertEqual(targets.resolve("FakeNotes") { _ in approved }, approved)
    }
}
