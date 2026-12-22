import Foundation

/// Stop requests for `runSteps`. They arrive on a second connection, because the batch's own connection
/// is busy and the batch holds the provider lock.
public final class BatchRunCancellation: @unchecked Sendable {
    public static let shared = BatchRunCancellation()
    private static let maxPendingRunIds = 16

    private let lock = NSLock()
    private var isActive = false
    private var activeRunId: String?
    private var activeCancelled = false
    /// Stops that named a run before it started, so a stop sent right after the request still lands.
    private var pendingRunIds: [String] = []

    public init() {}

    public func begin(runId: String?) {
        lock.lock()
        defer { lock.unlock() }
        isActive = true
        activeRunId = runId
        activeCancelled = false
        if let runId, let pending = pendingRunIds.firstIndex(of: runId) {
            pendingRunIds.remove(at: pending)
            activeCancelled = true
        }
    }

    public func end() {
        lock.lock()
        defer { lock.unlock() }
        isActive = false
        activeRunId = nil
        activeCancelled = false
    }

    /// Without a run id, stops whichever batch is running. Returns whether a running batch was told to stop.
    @discardableResult
    public func cancel(runId: String?) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if isActive, runId == nil || runId == activeRunId {
            activeCancelled = true
            return true
        }
        if let runId {
            pendingRunIds.append(runId)
            if pendingRunIds.count > Self.maxPendingRunIds {
                pendingRunIds.removeFirst()
            }
        }
        return false
    }

    public struct Stopped: Error {}

    /// Called right before each input a step delivers: a stop that came while the step was reading the app
    /// must keep that input from being sent. Outside a batch nothing is ever stopped.
    public func checkBeforeInput() throws {
        if isCancelled { throw Stopped() }
    }

    public var isCancelled: Bool {
        lock.lock()
        defer { lock.unlock() }
        return activeCancelled
    }

    /// Sleeps in short slices so a stop ends the wait early. Returns false when stopped.
    public func sleep(milliseconds: Int, sliceMilliseconds: Int = 10) -> Bool {
        var remaining = milliseconds
        while remaining > 0 {
            if isCancelled { return false }
            let slice = min(remaining, sliceMilliseconds)
            usleep(useconds_t(slice * 1_000))
            remaining -= slice
        }
        return !isCancelled
    }
}
