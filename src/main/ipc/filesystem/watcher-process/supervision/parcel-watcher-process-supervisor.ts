import type { ChildProcess } from 'node:child_process'
import { restartCancelledWatcherChild } from './parcel-watcher-cancellation-restart'
import { WatcherCancellationTracker } from './parcel-watcher-cancellation-tracker'
import { getWatcherProcessEntryPath, watcherProcessEntryExists } from '../parcel-watcher-entry-path'
import { WatcherChildSlot } from '../child-lifecycle/parcel-watcher-child-slot'
import * as termination from '../child-lifecycle/parcel-watcher-child-termination'
import * as launch from '../child-lifecycle/parcel-watcher-child-launch'
import * as ipc from '../child-lifecycle/parcel-watcher-child-messaging'
import * as recovery from './parcel-watcher-child-recovery'
import { resetWatcherChildRegistryForTest } from '../child-lifecycle/parcel-watcher-child-registry'
import { WatcherSupervisorCapacityWait } from './parcel-watcher-supervisor-capacity-wait'
import { WatcherProcessCrashFuse } from '../../../../filesystem/watcher-process/parcel-watcher-crash-fuse'
import { WatcherDeliveryHealthMonitor } from '../event-delivery/parcel-watcher-delivery-health'
import {
  type PendingWatcherUnsubscribe,
  resolvePendingWatcherUnsubscribes
} from './parcel-watcher-host-subscriptions'
import { cancelPendingWatcherSubscribe } from './parcel-watcher-pending-cancellation'
import type { WatcherProcessFailure } from '../../../../filesystem/watcher-process/parcel-watcher-process-failure'
import type {
  WatcherProcessSubscribeOptions,
  WatcherToHostMessage
} from '../../../../filesystem/watcher-process/parcel-watcher-process-protocol'
import type {
  WatcherProcessCallback,
  WatcherProcessHooks,
  WatcherProcessSubscription,
  WatcherProcessSubscriptionRecord
} from '../../../../filesystem/watcher-process/parcel-watcher-process-subscription'
import type { WatcherProcessSupervisorOptions } from './parcel-watcher-process-supervisor-options'
import {
  sendWatcherSubscribe,
  subscribeThroughWatcherSupervisor
} from './parcel-watcher-supervisor-subscribe'
import { disposeWatcherSupervisor } from './parcel-watcher-supervisor-disposal'
import { handleWatcherSupervisorMessage } from './parcel-watcher-supervisor-message'
import { WatcherOwnedChildren } from '../child-lifecycle/parcel-watcher-owned-children'

export class WatcherProcessSupervisor {
  private nextSubscriptionId = 1
  private readonly crashFuse = new WatcherProcessCrashFuse()
  private shutdown = { requested: false, disposalRevision: 0 }
  private disposeAbort = new AbortController()
  private disposalBarrier: Promise<void> | null = null
  private readonly slot = new WatcherChildSlot()
  private readonly terminationQueue = new termination.WatcherTerminationQueue()
  private readonly records = new Map<number, WatcherProcessSubscriptionRecord>()
  private readonly deliveryHealth = new WatcherDeliveryHealthMonitor(this.records, this.crashFuse)
  private readonly pendingUnsubscribes = new Map<number, PendingWatcherUnsubscribe>()
  private readonly cancelledSubscribes = new WatcherCancellationTracker()
  private readonly capacityWait = new WatcherSupervisorCapacityWait()
  private ownedChildren = new WatcherOwnedChildren()
  private readonly drainingChildren = new Set<ChildProcess>()

  constructor(private readonly options: WatcherProcessSupervisorOptions = {}) {}

  subscribe(
    dir: string,
    callback: WatcherProcessCallback,
    opts: WatcherProcessSubscribeOptions,
    hooks: WatcherProcessHooks = {}
  ): Promise<WatcherProcessSubscription> {
    const queued =
      this.terminationQueue.waitFor(() => this.subscribe(dir, callback, opts, hooks)) ??
      launch.waitForRustSidecarBeforeLaunch(
        this.options.entryPath === undefined,
        () => this.subscribe(dir, callback, opts, hooks),
        { signal: hooks.signal, disposeSignal: this.disposeAbort.signal }
      )
    if (queued) {
      return queued
    }
    return this.capacityWait.run(
      subscribeThroughWatcherSupervisor({
        dir,
        callback,
        opts,
        hooks,
        shutdownRequested: this.shutdown.requested,
        entryPath: this.options.entryPath ?? getWatcherProcessEntryPath(),
        useInProcessVitestFallback: this.options.useInProcessVitestFallback ?? true,
        allocateId: () => this.nextSubscriptionId++,
        records: this.records,
        pendingUnsubscribes: this.pendingUnsubscribes,
        ensureWatcherProcess: (entryPath) => this.ensureWatcherProcess(entryPath),
        getChild: () => this.slot.child,
        getTerminationPromise: () => this.terminationQueue.getCurrent() ?? this.disposalBarrier,
        killWatcherChildIfIdle: () => this.killWatcherChildIfIdle(),
        terminateUnavailableChild: (child) => this.terminateUnavailableChild(child),
        sendSubscribe: sendWatcherSubscribe,
        sendToChild: ipc.sendToWatcherChild,
        cancelPendingSubscribe: (record, error) => this.cancelPendingSubscribe(record, error)
      }),
      () => this.subscribe(dir, callback, opts, hooks),
      hooks.signal
    )
  }

  dispose(): void {
    this.shutdown.requested = true
    this.shutdown.disposalRevision++
    this.disposeAbort.abort()
    this.capacityWait.dispose()
    this.deliveryHealth.dispose()
    const proc = this.slot.child
    this.slot.child = null
    const existingBarrier = this.terminationQueue.getCurrent() ?? this.disposalBarrier
    const { canaryDir, barrier } = disposeWatcherSupervisor(
      proc,
      this.slot.terminating,
      existingBarrier,
      this.getRecoveryBindings(),
      this.slot.canaryDir
    )
    this.slot.canaryDir = canaryDir
    this.disposalBarrier = barrier
  }

  resetForTest(): void {
    this.dispose()
    this.ownedChildren = new WatcherOwnedChildren()
    this.shutdown.requested = false
    this.disposeAbort = new AbortController()
    this.disposalBarrier = null
    this.slot.terminating = null
    this.terminationQueue.resetForTest()
    this.crashFuse.reset()
    resetWatcherChildRegistryForTest()
  }

  disposeAndWait = (): Promise<void> => this.ownedChildren.disposeAndWait(() => this.dispose())

  private getRecoveryBindings(): recovery.WatcherRecoveryBindings {
    return {
      records: this.records,
      pendingUnsubscribes: this.pendingUnsubscribes,
      cancelledSubscribes: this.cancelledSubscribes,
      crashFuse: this.crashFuse,
      ensureWatcherProcess: () => this.ensureWatcherProcess(),
      sendSubscribe: sendWatcherSubscribe,
      removeCanary: () => this.slot.removeCanary()
    }
  }

  private ensureWatcherProcess(
    entryPath = this.options.entryPath ?? getWatcherProcessEntryPath()
  ): ChildProcess | null {
    if (this.shutdown.requested || this.slot.terminating) {
      return null
    }
    if (ipc.isWatcherChildConnected(this.slot.child)) {
      return this.slot.child
    }
    if (this.crashFuse.isOpen() || !watcherProcessEntryExists(entryPath)) {
      return null
    }
    const replacedDeadChild = this.slot.child
    if (replacedDeadChild) {
      this.drainingChildren.add(replacedDeadChild)
    }
    const existingRecords = replacedDeadChild ? Array.from(this.records.values()) : []
    const launched = launch.launchWatcherChild(
      entryPath,
      this.slot.canaryDir,
      (child, message) => {
        if (this.slot.child === child || this.slot.terminating === child) {
          this.handleChildMessage(child, message)
        } else if (
          this.drainingChildren.has(child) &&
          (message.op === 'events' || message.op === 'overflow')
        ) {
          this.handleChildMessage(child, message)
        }
      },
      (child, code, signal) => this.handleChildGone(child, code, signal),
      this.options.entryPath === undefined
    )
    if (!launched) {
      this.slot.canaryDir = null
      return null
    }
    this.slot.canaryDir = launched.canaryDir
    this.slot.child = this.ownedChildren.track(launched.child)
    this.deliveryHealth.childStarted(this.options.onDeliveryStallChange)
    if (replacedDeadChild) {
      recovery.replayRecordsOntoReplacementChild(
        replacedDeadChild,
        launched.child,
        existingRecords,
        this.getRecoveryBindings()
      )
    }
    return launched.child
  }

  private handleChildMessage(sourceChild: ChildProcess, message: WatcherToHostMessage): void {
    if (message.op === 'delivery-health') {
      if (this.slot.child === sourceChild) {
        this.deliveryHealth.update(message.state)
      }
      return
    }
    const disposalRevision = this.shutdown.disposalRevision
    handleWatcherSupervisorMessage(message, {
      records: this.records,
      pendingUnsubscribes: this.pendingUnsubscribes,
      cancelledSubscribes: this.cancelledSubscribes,
      child: sourceChild,
      cancelPendingSubscribe: (record, error) => this.cancelPendingSubscribe(record, error),
      restartAfterCancelledSubscribe: (child) => this.restartAfterCancelledSubscribe(child),
      terminateUnavailableChild: (child) =>
        child ? void this.terminateUnavailableChild(child) : undefined,
      shouldReportTerminalError: () => this.shutdown.disposalRevision === disposalRevision,
      killWatcherChildIfIdle: () =>
        termination.ignoreWatcherTermination(this.killWatcherChildIfIdle())
    })
  }

  private handleChildGone(
    proc: ChildProcess,
    code?: number | null,
    signal?: NodeJS.Signals | null
  ): void {
    this.drainingChildren.delete(proc)
    if (this.slot.child !== proc) {
      return
    }
    if (code === undefined) {
      this.terminateUnavailableChild(proc)
      return
    }
    this.slot.child = null
    this.deliveryHealth.reset()
    this.cancelledSubscribes.completeForChild(proc)
    resolvePendingWatcherUnsubscribes(this.pendingUnsubscribes)
    recovery.recoverWatcherRecordsAfterChildGone(
      this.getRecoveryBindings(),
      this.shutdown.requested,
      code,
      signal
    )
  }

  private finishTermination = (exited: boolean): boolean => {
    this.slot.terminating = null
    if (!exited) {
      this.shutdown.requested = true
    }
    return !this.shutdown.requested
  }

  private terminateUnavailableChild(requestedChild: ChildProcess | null): Promise<void> {
    const current = this.terminationQueue.getCurrent()
    const proc = requestedChild ?? this.slot.terminating
    if (current || !proc) {
      return current ?? Promise.resolve()
    }
    return this.trackTermination(
      proc,
      recovery.terminateDisconnectedWatcherChild(
        proc,
        this.getRecoveryBindings(),
        this.finishTermination
      )
    )
  }

  private killWatcherChildIfIdle(): Promise<void> {
    const current = this.terminationQueue.getCurrent()
    const proc = this.slot.child
    if (current || !proc || this.records.size > 0) {
      return current ?? Promise.resolve()
    }
    return this.trackTermination(
      proc,
      termination.terminateIdleWatcherChild(proc, this.pendingUnsubscribes, () => {
        this.slot.terminating = null
      })
    )
  }

  private cancelPendingSubscribe(
    record: WatcherProcessSubscriptionRecord,
    error: WatcherProcessFailure
  ): void {
    cancelPendingWatcherSubscribe({
      record,
      error,
      records: this.records,
      child: this.slot.child,
      cancelledSubscribes: this.cancelledSubscribes,
      onChildUnavailable: (child) => this.terminateUnavailableChild(child),
      restartChild: (child) => this.restartAfterCancelledSubscribe(child),
      sendCancel: (child, id) => ipc.sendToWatcherChild(child, { op: 'cancel-subscribe', id })
    })
  }

  private restartAfterCancelledSubscribe(proc: ChildProcess | null): Promise<void> {
    const active = this.terminationQueue.getCurrent()
    if (active || !proc || !this.cancelledSubscribes.beginRestart(proc)) {
      return active ?? Promise.resolve()
    }
    return this.trackTermination(
      proc,
      restartCancelledWatcherChild(proc, this.getRecoveryBindings(), this.finishTermination)
    )
  }

  private trackTermination(proc: ChildProcess, work: Promise<void>): Promise<void> {
    if (this.slot.child === proc) {
      this.slot.child = null
    }
    this.slot.beginTermination(proc)
    return this.terminationQueue.track(work)
  }
}
