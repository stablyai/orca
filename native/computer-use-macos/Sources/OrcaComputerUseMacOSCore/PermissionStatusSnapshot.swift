import Dispatch
import Foundation

public struct PermissionStatusSnapshot: Equatable, Sendable {
    public let accessibilityGranted: Bool
    public let screenshotsGranted: Bool

    public init(accessibilityGranted: Bool, screenshotsGranted: Bool) {
        self.accessibilityGranted = accessibilityGranted
        self.screenshotsGranted = screenshotsGranted
    }

    public var allGranted: Bool {
        accessibilityGranted && screenshotsGranted
    }
}

public enum PermissionRefreshTarget: Equatable, Sendable {
    case all
    case accessibility
    case screenshots

    public func isSatisfied(by snapshot: PermissionStatusSnapshot) -> Bool {
        switch self {
        case .all:
            snapshot.allGranted
        case .accessibility:
            snapshot.accessibilityGranted
        case .screenshots:
            snapshot.screenshotsGranted
        }
    }
}

public struct PermissionWindowRefreshState: Equatable, Sendable {
    public let target: PermissionRefreshTarget
    public private(set) var isMainWindowOpen = false
    public private(set) var isDragAssistantOpen = false
    public private(set) var latestSnapshot: PermissionStatusSnapshot?

    public init(target: PermissionRefreshTarget = .all) {
        self.target = target
    }

    public var shouldPoll: Bool {
        guard isMainWindowOpen || isDragAssistantOpen, let latestSnapshot else {
            return false
        }
        return !target.isSatisfied(by: latestSnapshot)
    }

    public mutating func mainWindowDidOpen() {
        isMainWindowOpen = true
    }

    public mutating func mainWindowDidClose() {
        isMainWindowOpen = false
    }

    public mutating func dragAssistantDidOpen() {
        isDragAssistantOpen = true
    }

    public mutating func dragAssistantDidClose() {
        isDragAssistantOpen = false
    }

    public mutating func recordSnapshot(_ snapshot: PermissionStatusSnapshot) {
        latestSnapshot = snapshot
    }

    public mutating func invalidate() {
        isMainWindowOpen = false
        isDragAssistantOpen = false
    }
}

public enum PermissionStatusSnapshotProbe {
    public typealias Probe = @Sendable () -> Bool

    private static let probeQueue = DispatchQueue(
        label: "com.stablyai.orca.computer-use-permission-status",
        attributes: .concurrent
    )

    public static func capture(
        accessibilityProbe: @escaping Probe,
        screenshotsProbe: @escaping Probe
    ) -> PermissionStatusSnapshot {
        let result = PermissionStatusSnapshotResult()
        let group = DispatchGroup()

        group.enter()
        probeQueue.async {
            result.recordAccessibility(accessibilityProbe())
            group.leave()
        }
        group.enter()
        probeQueue.async {
            result.recordScreenshots(screenshotsProbe())
            group.leave()
        }
        group.wait()
        return result.snapshot
    }
}

public final class PermissionStatusRefreshCoordinator: @unchecked Sendable {
    public typealias PollGate = @Sendable () -> Bool
    public typealias SnapshotProbe = @Sendable () -> PermissionStatusSnapshot
    public typealias SnapshotHandler = @Sendable (PermissionStatusSnapshot) -> Void

    private let callbackQueue: DispatchQueue
    private let handler: SnapshotHandler
    private let probe: SnapshotProbe
    private let shouldPoll: PollGate
    private let stateLock = NSLock()
    private let workerQueue: DispatchQueue
    private var pollingGeneration: UInt64 = 0
    private var pollingInterval: TimeInterval?
    private var refreshInFlight = false
    private var scheduledPollTimer: DispatchSourceTimer?

    public init(
        workerQueue: DispatchQueue = DispatchQueue(
            label: "com.stablyai.orca.computer-use-permission-refresh",
            qos: .userInitiated
        ),
        callbackQueue: DispatchQueue = .main,
        shouldPoll: @escaping PollGate = { true },
        probe: @escaping SnapshotProbe,
        handler: @escaping SnapshotHandler
    ) {
        self.workerQueue = workerQueue
        self.callbackQueue = callbackQueue
        self.shouldPoll = shouldPoll
        self.probe = probe
        self.handler = handler
    }

    deinit {
        stopPolling()
    }

    public var isPolling: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return pollingInterval != nil
    }

    internal var hasScheduledPoll: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return scheduledPollTimer != nil
    }

    public func refresh() {
        startRefresh(expectedGeneration: nil)
    }

    public func startPolling(interval: TimeInterval) {
        precondition(interval > 0, "polling interval must be positive")
        stateLock.lock()
        defer { stateLock.unlock() }
        if pollingInterval == interval {
            if !refreshInFlight && scheduledPollTimer == nil {
                schedulePollTimerLocked(interval: interval, generation: pollingGeneration)
            }
            return
        }
        pollingInterval = interval
        pollingGeneration &+= 1
        scheduledPollTimer?.cancel()
        scheduledPollTimer = nil
        if !refreshInFlight {
            schedulePollTimerLocked(interval: interval, generation: pollingGeneration)
        }
    }

    public func stopPolling() {
        stateLock.lock()
        defer { stateLock.unlock() }
        pollingInterval = nil
        pollingGeneration &+= 1
        scheduledPollTimer?.cancel()
        scheduledPollTimer = nil
    }

    private func startRefresh(expectedGeneration: UInt64?) {
        stateLock.lock()
        if let expectedGeneration {
            guard pollingInterval != nil, pollingGeneration == expectedGeneration else {
                stateLock.unlock()
                return
            }
        }
        guard !refreshInFlight else {
            stateLock.unlock()
            return
        }
        scheduledPollTimer?.cancel()
        scheduledPollTimer = nil
        refreshInFlight = true
        stateLock.unlock()

        workerQueue.async { [self] in
            let snapshot = probe()
            callbackQueue.async { [self] in
                stateLock.lock()
                refreshInFlight = false
                stateLock.unlock()
                handler(snapshot)
                scheduleNextPollIfNeeded()
            }
        }
    }

    private func scheduleNextPollIfNeeded() {
        stateLock.lock()
        defer { stateLock.unlock() }
        guard let interval = pollingInterval, !refreshInFlight, scheduledPollTimer == nil else {
            return
        }
        schedulePollTimerLocked(interval: interval, generation: pollingGeneration)
    }

    private func schedulePollTimerLocked(interval: TimeInterval, generation: UInt64) {
        let timer = DispatchSource.makeTimerSource(queue: callbackQueue)
        timer.schedule(deadline: .now() + interval)
        timer.setEventHandler { [weak self] in
            self?.handleScheduledPoll(generation: generation)
        }
        scheduledPollTimer = timer
        timer.resume()
    }

    private func handleScheduledPoll(generation: UInt64) {
        stateLock.lock()
        guard pollingInterval != nil, pollingGeneration == generation else {
            stateLock.unlock()
            return
        }
        scheduledPollTimer?.cancel()
        scheduledPollTimer = nil
        stateLock.unlock()

        guard shouldPoll() else {
            scheduleNextPollIfNeeded()
            return
        }
        startRefresh(expectedGeneration: generation)
    }
}

private final class PermissionStatusSnapshotResult: @unchecked Sendable {
    private let lock = NSLock()
    private var accessibilityGranted = false
    private var screenshotsGranted = false

    var snapshot: PermissionStatusSnapshot {
        lock.lock()
        defer { lock.unlock() }
        return PermissionStatusSnapshot(
            accessibilityGranted: accessibilityGranted,
            screenshotsGranted: screenshotsGranted
        )
    }

    func recordAccessibility(_ granted: Bool) {
        lock.lock()
        accessibilityGranted = granted
        lock.unlock()
    }

    func recordScreenshots(_ granted: Bool) {
        lock.lock()
        screenshotsGranted = granted
        lock.unlock()
    }
}
