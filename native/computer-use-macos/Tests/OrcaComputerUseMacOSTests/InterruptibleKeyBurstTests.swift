import XCTest
@testable import OrcaComputerUseMacOSCore

final class InterruptibleKeyBurstTests: XCTestCase {
    /// A stop at any moment must leave every pressed key released.
    func testStopNeverLeavesAKeyDown() {
        // Chords of three keys held together, then plain down/up pairs.
        var events: [Bool] = []
        for _ in 0..<40 { events += [true, true, true, false, false, false] }
        for _ in 0..<200 { events += [true, false] }
        for stopAfter in stride(from: 0, through: events.count, by: 7) {
            var posted: [Bool] = []
            let finished = InterruptibleKeyBurst.post(
                events,
                isKeyDown: { $0 },
                post: { posted.append($0) },
                shouldStop: { posted.count >= stopAfter },
                pause: {}
            )
            XCTAssertEqual(posted.filter { $0 }.count, posted.filter { !$0 }.count, "stop after \(stopAfter)")
            XCTAssertEqual(finished, posted.count == events.count)
            if stopAfter + InterruptibleKeyBurst.eventsPerCheck + 6 < events.count {
                XCTAssertFalse(finished, "a stop after \(stopAfter) must end the burst")
            }
        }
    }
}
