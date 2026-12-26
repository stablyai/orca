import Dispatch
import Foundation
@testable import OrcaComputerUseMacOSCore
import XCTest

private final class LockedBox<T>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: T

    init(_ value: T) {
        self.value = value
    }

    func withLock<R>(_ body: (inout T) -> R) -> R {
        lock.lock()
        defer { lock.unlock() }
        return body(&value)
    }
}

final class PermissionWindowRefreshTests: XCTestCase {
    func testPollingContinuesAfterFirstGrantClosesAssistantAndStopsWhenAllGranted() {
        let workerQueue = DispatchQueue(label: "test.permission-refresh.worker")
        let callbackQueue = DispatchQueue(label: "test.permission-refresh.callback")
        let snapshots = [
            PermissionStatusSnapshot(accessibilityGranted: false, screenshotsGranted: false),
            PermissionStatusSnapshot(accessibilityGranted: true, screenshotsGranted: false),
            PermissionStatusSnapshot(accessibilityGranted: true, screenshotsGranted: true)
        ]
        let probeIndex = LockedBox(0)
        let allowThirdProbe = DispatchSemaphore(value: 0)
        let state = LockedBox(PermissionWindowRefreshState(target: .all))
        state.withLock {
            $0.mainWindowDidOpen()
            $0.dragAssistantDidOpen()
        }

        let gotFirst = expectation(description: "first snapshot")
        let gotSecond = expectation(description: "second snapshot after assistant closes")
        let gotThird = expectation(description: "third snapshot stops polling")
        let received = LockedBox<[PermissionStatusSnapshot]>([])
        let coordinatorBox = LockedBox<PermissionStatusRefreshCoordinator?>(nil)

        let coordinator = PermissionStatusRefreshCoordinator(
            workerQueue: workerQueue,
            callbackQueue: callbackQueue,
            probe: {
                let index = probeIndex.withLock { current -> Int in
                    let next = current
                    current += 1
                    return next
                }
                if index == 2 {
                    allowThirdProbe.wait()
                }
                return snapshots[min(index, snapshots.count - 1)]
            },
            handler: { snapshot in
                let count = received.withLock { list -> Int in
                    list.append(snapshot)
                    return list.count
                }
                let shouldPoll = state.withLock { refreshState -> Bool in
                    refreshState.recordSnapshot(snapshot)
                    if snapshot.accessibilityGranted && !snapshot.allGranted {
                        refreshState.dragAssistantDidClose()
                    }
                    return refreshState.shouldPoll
                }
                if let coord = coordinatorBox.withLock({ $0 }) {
                    if shouldPoll {
                        coord.startPolling(interval: 0.01)
                    } else {
                        coord.stopPolling()
                    }
                }
                switch count {
                case 1: gotFirst.fulfill()
                case 2: gotSecond.fulfill()
                case 3: gotThird.fulfill()
                default: XCTFail("Unexpected probe after all permissions became ready")
                }
            }
        )
        coordinatorBox.withLock { $0 = coordinator }
        coordinator.refresh()

        wait(for: [gotFirst, gotSecond], timeout: 2)
        XCTAssertTrue(state.withLock { !$0.isDragAssistantOpen && $0.isMainWindowOpen && $0.shouldPoll })
        XCTAssertTrue(coordinator.isPolling)

        allowThirdProbe.signal()
        wait(for: [gotThird], timeout: 2)
        callbackQueue.sync {}

        XCTAssertFalse(state.withLock(\.shouldPoll))
        XCTAssertFalse(coordinator.isPolling)
        XCTAssertFalse(coordinator.hasScheduledPoll)
        XCTAssertEqual(received.withLock { $0 }, snapshots)
        XCTAssertEqual(probeIndex.withLock { $0 }, 3)
        coordinatorBox.withLock { $0 = nil }
    }

    func testClosingMainWindowStopsPollingAndLateSnapshotDoesNotRestartIt() {
        let workerQueue = DispatchQueue(label: "test.permission-refresh.close.worker")
        let callbackQueue = DispatchQueue(label: "test.permission-refresh.close.callback")
        let probeStarted = DispatchSemaphore(value: 0)
        let allowProbeFinish = DispatchSemaphore(value: 0)
        let handlerCalled = expectation(description: "late snapshot handled")

        let state = LockedBox(PermissionWindowRefreshState(target: .all))
        state.withLock {
            $0.mainWindowDidOpen()
            $0.dragAssistantDidOpen()
        }
        let coordinatorBox = LockedBox<PermissionStatusRefreshCoordinator?>(nil)

        let coordinator = PermissionStatusRefreshCoordinator(
            workerQueue: workerQueue,
            callbackQueue: callbackQueue,
            probe: {
                probeStarted.signal()
                allowProbeFinish.wait()
                return PermissionStatusSnapshot(accessibilityGranted: false, screenshotsGranted: false)
            },
            handler: { snapshot in
                let shouldPoll = state.withLock { refreshState -> Bool in
                    refreshState.recordSnapshot(snapshot)
                    return refreshState.shouldPoll
                }
                if let coord = coordinatorBox.withLock({ $0 }) {
                    if shouldPoll {
                        coord.startPolling(interval: 0.01)
                    } else {
                        coord.stopPolling()
                    }
                }
                handlerCalled.fulfill()
            }
        )
        coordinatorBox.withLock { $0 = coordinator }
        coordinator.refresh()

        probeStarted.wait()
        state.withLock {
            $0.mainWindowDidClose()
            $0.dragAssistantDidClose()
        }
        coordinator.stopPolling()
        allowProbeFinish.signal()

        wait(for: [handlerCalled], timeout: 2)
        callbackQueue.sync {}

        XCTAssertFalse(state.withLock(\.shouldPoll))
        XCTAssertFalse(coordinator.isPolling)
        XCTAssertFalse(coordinator.hasScheduledPoll)
        coordinatorBox.withLock { $0 = nil }
    }

    func testInitialReadySnapshotDoesNotStartPolling() {
        let workerQueue = DispatchQueue(label: "test.permission-refresh.ready.worker")
        let callbackQueue = DispatchQueue(label: "test.permission-refresh.ready.callback")
        let ready = expectation(description: "ready snapshot handled")

        let state = LockedBox(PermissionWindowRefreshState(target: .all))
        state.withLock { $0.mainWindowDidOpen() }
        XCTAssertFalse(state.withLock(\.shouldPoll))

        let coordinatorBox = LockedBox<PermissionStatusRefreshCoordinator?>(nil)
        let coordinator = PermissionStatusRefreshCoordinator(
            workerQueue: workerQueue,
            callbackQueue: callbackQueue,
            probe: {
                PermissionStatusSnapshot(accessibilityGranted: true, screenshotsGranted: true)
            },
            handler: { snapshot in
                let shouldPoll = state.withLock { refreshState -> Bool in
                    refreshState.recordSnapshot(snapshot)
                    return refreshState.shouldPoll
                }
                if let coord = coordinatorBox.withLock({ $0 }), !shouldPoll {
                    coord.stopPolling()
                }
                ready.fulfill()
            }
        )
        coordinatorBox.withLock { $0 = coordinator }
        coordinator.refresh()

        wait(for: [ready], timeout: 2)
        callbackQueue.sync {}

        XCTAssertFalse(state.withLock(\.shouldPoll))
        XCTAssertFalse(coordinator.isPolling)
        XCTAssertFalse(coordinator.hasScheduledPoll)
        coordinatorBox.withLock { $0 = nil }
    }

    func testTargetedPermissionRefreshLifecycle() {
        var state = PermissionWindowRefreshState(target: .accessibility)
        XCTAssertFalse(state.shouldPoll)

        state.mainWindowDidOpen()
        state.dragAssistantDidOpen()
        state.recordSnapshot(PermissionStatusSnapshot(accessibilityGranted: false, screenshotsGranted: false))
        XCTAssertTrue(state.shouldPoll)

        // Granting the unrelated permission leaves the targeted refresh active.
        state.recordSnapshot(PermissionStatusSnapshot(accessibilityGranted: false, screenshotsGranted: true))
        XCTAssertTrue(state.shouldPoll)

        // Closing the main window keeps polling while the targeted drag assistant stays open.
        state.mainWindowDidClose()
        XCTAssertTrue(state.shouldPoll)

        // Closing the assistant keeps polling while the main window stays open.
        state.mainWindowDidOpen()
        state.dragAssistantDidClose()
        XCTAssertTrue(state.shouldPoll)

        // Granting the target permission stops polling even if the other remains missing.
        state.recordSnapshot(PermissionStatusSnapshot(accessibilityGranted: true, screenshotsGranted: false))
        XCTAssertFalse(state.shouldPoll)

        // Screenshots target obeys the symmetric condition.
        var screenshotsState = PermissionWindowRefreshState(target: .screenshots)
        screenshotsState.mainWindowDidOpen()
        screenshotsState.recordSnapshot(PermissionStatusSnapshot(accessibilityGranted: true, screenshotsGranted: false))
        XCTAssertTrue(screenshotsState.shouldPoll)
        screenshotsState.recordSnapshot(PermissionStatusSnapshot(accessibilityGranted: false, screenshotsGranted: true))
        XCTAssertFalse(screenshotsState.shouldPoll)

        // Invalidate disables polling regardless of missing permissions.
        screenshotsState.recordSnapshot(PermissionStatusSnapshot(accessibilityGranted: false, screenshotsGranted: false))
        screenshotsState.dragAssistantDidOpen()
        XCTAssertTrue(screenshotsState.shouldPoll)
        screenshotsState.invalidate()
        XCTAssertFalse(screenshotsState.shouldPoll)
    }

    func testDeinitReleasesCoordinatorAndCancelsScheduledPoll() {
        let callbackQueue = DispatchQueue(label: "test.permission-refresh.deinit.callback")
        weak var weakCoordinator: PermissionStatusRefreshCoordinator?

        do {
            let coordinator = PermissionStatusRefreshCoordinator(
                callbackQueue: callbackQueue,
                probe: {
                    PermissionStatusSnapshot(accessibilityGranted: false, screenshotsGranted: false)
                },
                handler: { _ in }
            )
            weakCoordinator = coordinator
            coordinator.startPolling(interval: 60)
            XCTAssertTrue(coordinator.isPolling)
            XCTAssertTrue(coordinator.hasScheduledPoll)
        }

        callbackQueue.sync {}
        XCTAssertNil(weakCoordinator)
    }

    func testPollGateSkipsProbesWhileLockedAndResumesWhenUnlocked() {
        let workerQueue = DispatchQueue(label: "test.permission-refresh.gate.worker")
        let callbackQueue = DispatchQueue(label: "test.permission-refresh.gate.callback")
        let unlocked = LockedBox(false)
        let sawLockedSkip = LockedBox(false)
        let probeCount = LockedBox(0)

        let gatedTickObserved = expectation(description: "locked poll gate skipped probe")
        let unlockedProbeRan = expectation(description: "probe ran once unlocked")
        let coordinatorBox = LockedBox<PermissionStatusRefreshCoordinator?>(nil)

        let coordinator = PermissionStatusRefreshCoordinator(
            workerQueue: workerQueue,
            callbackQueue: callbackQueue,
            shouldPoll: {
                let isUnlocked = unlocked.withLock { $0 }
                if !isUnlocked {
                    let shouldFulfill = sawLockedSkip.withLock { seen -> Bool in
                        guard !seen else { return false }
                        seen = true
                        return true
                    }
                    if shouldFulfill {
                        gatedTickObserved.fulfill()
                    }
                }
                return isUnlocked
            },
            probe: {
                probeCount.withLock { $0 += 1 }
                return PermissionStatusSnapshot(accessibilityGranted: true, screenshotsGranted: true)
            },
            handler: { _ in
                coordinatorBox.withLock { $0 }?.stopPolling()
                unlockedProbeRan.fulfill()
            }
        )
        coordinatorBox.withLock { $0 = coordinator }
        coordinator.startPolling(interval: 0.01)

        wait(for: [gatedTickObserved], timeout: 2)
        XCTAssertEqual(probeCount.withLock { $0 }, 0)

        unlocked.withLock { $0 = true }
        wait(for: [unlockedProbeRan], timeout: 2)
        callbackQueue.sync {}

        XCTAssertEqual(probeCount.withLock { $0 }, 1)
        XCTAssertFalse(coordinator.isPolling)
        XCTAssertFalse(coordinator.hasScheduledPoll)
        coordinatorBox.withLock { $0 = nil }
    }
}
