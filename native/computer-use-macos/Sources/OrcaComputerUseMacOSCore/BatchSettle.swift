import Foundation

/// The wait after a batch: read the window until two reads in a row show the same state.
public enum BatchSettle {
    public static let defaultQuietMilliseconds = 80
    public static let defaultMaxMilliseconds = 600
    public static let hardCapMilliseconds = 1_500

    public struct Outcome<State> {
        public let state: State
        /// False when the cap ran out while the window was still changing.
        public let settled: Bool
        public let reads: Int
    }

    public static func clampedQuiet(_ requested: Double?) -> Int {
        guard let requested, requested.isFinite else { return defaultQuietMilliseconds }
        return min(max(Int(requested), 20), 500)
    }

    public static func clampedMax(_ requested: Double?) -> Int {
        guard let requested, requested.isFinite else { return defaultMaxMilliseconds }
        return min(max(Int(requested), 0), hardCapMilliseconds)
    }

    /// Returns nil when `pause` reports a stop.
    public static func run<State>(
        quietMilliseconds: Int,
        maxMilliseconds: Int,
        nowMilliseconds: () -> Double,
        read: () throws -> State,
        same: (State, State) -> Bool,
        pause: (Int) -> Bool
    ) rethrows -> Outcome<State>? {
        let started = nowMilliseconds()
        var previous = try read()
        var reads = 1
        while true {
            if nowMilliseconds() - started >= Double(maxMilliseconds) {
                return Outcome(state: previous, settled: false, reads: reads)
            }
            guard pause(quietMilliseconds) else { return nil }
            let current = try read()
            reads += 1
            if same(previous, current) {
                return Outcome(state: current, settled: true, reads: reads)
            }
            previous = current
        }
    }
}
