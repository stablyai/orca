// Serialize release changes per runtime; rename commits installation, so later cancellation cannot undo it.
// Removal runs only inside the host ownership fence, never beside installation.

import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import type {
  ManagedRuntimeInstallState,
  ManagedRuntimeOperation,
  ManagedRuntimeProgram
} from '#shared/agent-launch/installation/managed-runtime-install'
import { errorMessage } from '#shared/errors/error-message'
import type { MainHttpClient } from '../network/http-client'
import { RevisionedState, type RevisionClock } from '../runtime/events/revisioned-state'
import {
  resolveInstalledRuntimeRelease,
  runtimeReleaseMayBePublished,
  RUNTIME_REPAIR_SUFFIX,
  type ManagedRuntime
} from './managed-runtime-release'
import {
  installFailureForClients,
  installFailureText,
  installRuntimeRelease
} from './managed-runtime-release-install'
import { reclaimRuntimeReleases } from './managed-runtime-release-reclaim'
import {
  ManagedRuntimeAutoUpdater,
  type AutomaticInstall,
  type AutomaticRunFlags
} from './managed-runtime-auto-updater'

const DEADLINE_MS = 45 * 60_000

export type ManagedRuntimeInstallationDeps = {
  dataDirectory: string
  program: ManagedRuntimeProgram
  findExternal: () => Promise<boolean>
  /** Whether this host has a build to download, known without asking the release server. */
  hostHasBuild?: () => boolean
  /** Told the release launches resolve to each time this reads the disk; null when none is whole. */
  onRelease?: (folder: string | null) => void
  /** False while Orca shouldn't keep this copy current; absent means it should. */
  updatesEnabled?: () => boolean
  /** Reject unless no host workload uses this runtime. */
  fence: (work: () => Promise<void>) => Promise<void>
  fetcher?: MainHttpClient['fetch']
  /** Told when automatic updates are turned off while an automatic install runs; returns an unsubscribe. */
  watchUpdatesEnabled?: (onDisabled: () => void) => () => void
  /** Shared with the agent's other installation, so a stream switching between them stays ordered. */
  revisions?: RevisionClock
}

type Run = { id: string; controller: AbortController; committed: boolean } & AutomaticRunFlags

type ReleaseChangeListener = (agent: string, releaseChanged: boolean) => void
const releaseChangeListeners = new Set<ReleaseChangeListener>()
export function onManagedRuntimeReleasesChanged(listener: ReleaseChangeListener): () => void {
  releaseChangeListeners.add(listener)
  return () => releaseChangeListeners.delete(listener)
}
type InstalledFacts = Omit<
  ManagedRuntimeInstallState,
  'agent' | 'program' | 'revision' | 'operation'
>

const unavailableText = (label: string): string =>
  `${label} is not available on ${process.platform} ${process.arch}.`

export class ManagedRuntimeInstallation {
  private readonly state: RevisionedState<ManagedRuntimeOperation | null>
  private readonly root: string
  private running: Run | null = null
  private mutation: Promise<void>
  private facts: { phase: string; read: Promise<InstalledFacts> } | null = null
  private readonly autoUpdater: ManagedRuntimeAutoUpdater
  private noted: string | null | undefined

  constructor(
    private readonly agent: string,
    private readonly runtime: ManagedRuntime,
    private readonly deps: ManagedRuntimeInstallationDeps
  ) {
    this.state = new RevisionedState<ManagedRuntimeOperation | null>(null, deps.revisions)
    this.root = runtime.root(deps.dataDirectory)
    this.autoUpdater = new ManagedRuntimeAutoUpdater(runtime, this.root, {
      enabled: () => this.deps.updatesEnabled?.() !== false,
      busy: () => this.running !== null,
      hostHasBuild: deps.hostHasBuild,
      status: () => this.status(),
      install: (options) => this.install(options),
      ...(deps.watchUpdatesEnabled && { watchEnabled: deps.watchUpdatesEnabled }),
      changed: () => {
        this.facts = null
        this.state.set(this.state.get().value)
      }
    })
    this.mutation = this.reclaim()
  }

  /** Reread disk/PATH on fresh reads or phase changes, without a release lookup. */
  async status(fresh = true): Promise<ManagedRuntimeInstallState> {
    const { value: operation, revision } = this.state.get()
    const phase = `${operation?.id}:${operation?.phase}`
    let facts = this.facts
    if (fresh || facts?.phase !== phase) {
      const read = this.readInstalledFacts()
      facts = { phase, read }
      this.facts = facts
      read.catch(() => (this.facts = this.facts?.read === read ? null : this.facts))
    }
    return {
      agent: this.agent,
      program: this.deps.program,
      revision,
      ...(await facts.read),
      operation
    }
  }

  subscribe(onChange: () => void): () => void {
    return this.state.subscribe(onChange)
  }

  // Keep the last known version through transient absence during repair.
  private noteInstalled(version: string | null | undefined, removed = false): void {
    if (version || removed) {
      this.noted = version
    }
    this.runtime.noteInstalled?.(version === null ? (this.noted ?? null) : version)
  }

  /** Reads the disk before the pin, since what is installed can decide which releases it follows. */
  private readReleases() {
    const releases = resolveInstalledRuntimeRelease(this.root, (newest) => {
      this.noteInstalled(newest)
      return this.runtime.pin()
    })
    return { ...releases, pin: this.runtime.pin() }
  }

  private async readInstalledFacts(): Promise<InstalledFacts> {
    const { pin, release, broken, unreadable } = this.readReleases()
    // Until a pin is known, a verified local copy is usable and has no known update.
    const installedCurrent = release !== null && (pin === null || release.current)
    if (!unreadable || installedCurrent) {
      this.deps.onRelease?.(release?.folder ?? null)
    }
    // Unreadable is not absent; preserve clients’ last known installation state.
    if (unreadable && !installedCurrent) {
      throw new Error(`Couldn't read the installed ${this.runtime.label} files on this host.`)
    }
    const source = (await this.deps.findExternal()) ? 'external' : release ? 'managed' : null
    const installed = {
      installedVersion: release?.version ?? null,
      installedCurrent
    }
    // A pinned update this process will still run needs no Update; otherwise it does.
    const pinPending = await this.autoUpdater.pending({ source, ...installed })
    const damaged = !installedCurrent && (pin ? broken.includes(pin.version) : broken.length > 0)
    return {
      // A runtime that follows its latest release has no pin until something installed asks.
      available:
        pin !== null ||
        (this.runtime.refreshPin !== undefined && this.deps.hostHasBuild?.() !== false),
      version: pin?.version ?? null,
      ...(pin && { downloadBytes: pin.archiveBytes }),
      ...installed,
      ...(damaged && { damaged: true }),
      canRemove: release !== null || broken.length > 0,
      source,
      // A copy Orca isn't keeping current offers its own Update.
      ...(((this.runtime.refreshPin && this.deps.updatesEnabled?.() !== false) || pinPending) && {
        updatesAutomatically: true as const
      })
    }
  }

  updateIfBehind(onSettled?: AutomaticInstall['onSettled']): Promise<void> {
    return this.autoUpdater.updateIfBehind(() => runtimeReleaseMayBePublished(this.root), onSettled)
  }

  /** Turned off mid-download: stop the automatic install before it publishes, without declining it. */
  stopAutoUpdate(): void {
    this.autoUpdater.stop(this.running)
  }

  /** Join installs; canceled work must finish cleanup before another begins. */
  install(options?: AutomaticInstall): ManagedRuntimeOperation {
    const { label } = this.runtime
    const pin = this.runtime.pin()
    // A runtime that follows its latest release looks it up when the install runs.
    if (!pin && !this.runtime.refreshPin) {
      throw new Error(unavailableText(label))
    }
    const current = this.state.get().value
    const { running } = this
    if (running && current?.kind === 'remove') {
      throw new Error(`${label} is being removed. Try again after it finishes.`)
    }
    if (current && current.id === running?.id && !running.controller.signal.aborted) {
      this.autoUpdater.joined(running, options)
      return current
    }
    const run: Run = { id: randomUUID(), controller: new AbortController(), committed: false }
    this.autoUpdater.adopt(run, options, () => this.stopAutoUpdate())
    const operation: ManagedRuntimeOperation = {
      id: run.id,
      kind: 'install',
      phase: 'downloading',
      downloadedBytes: 0,
      totalBytes: pin?.archiveBytes ?? null
    }
    this.running = run
    this.state.set(operation)
    this.mutation = this.mutation.then(() => this.runInstall(run))
    if (options?.onSettled) {
      // A branch off the queue, so a throw here can't reach the next install.
      void this.mutation
        .then(() => options.onSettled?.(run))
        .catch((error: unknown) => console.warn('[managed-runtime] result not reported:', error))
    }
    return operation
  }

  remove(): ManagedRuntimeOperation {
    const current = this.state.get().value
    if (this.running && current?.kind === 'remove') {
      return current
    }
    if (this.running) {
      throw new Error(`${this.runtime.label} is installing. Try again after it finishes.`)
    }
    const run: Run = { id: randomUUID(), controller: new AbortController(), committed: false }
    const operation: ManagedRuntimeOperation = {
      id: run.id,
      kind: 'remove',
      phase: 'removing',
      downloadedBytes: 0,
      totalBytes: null
    }
    this.running = run
    this.state.set(operation)
    this.mutation = this.mutation.then(() => this.runRemove(run))
    return operation
  }

  runs(operationId: string): boolean {
    return this.state.get().value?.id === operationId
  }

  /** Await unwinding; already-committed installs succeed despite cancellation. */
  async cancel(operationId: string): Promise<ManagedRuntimeOperation | null> {
    const current = this.state.get().value
    if (current?.id !== operationId) {
      throw new Error(`That ${this.runtime.label} installation is no longer running.`)
    }
    if (current.kind === 'remove') {
      throw new Error(`Removing ${this.runtime.label} cannot be cancelled.`)
    }
    const run = this.running
    if (run?.id === operationId && !run.committed) {
      run.controller.abort()
    }
    await this.mutation
    return this.state.get().value
  }

  private publish(run: Run, patch: Partial<ManagedRuntimeOperation>): void {
    const operation = this.state.get().value
    // Once aborted, unwinding progress is stale; only final outcomes may advance state.
    const settles =
      patch.phase === 'succeeded' || patch.phase === 'cancelled' || patch.phase === 'failed'
    if (operation?.id === run.id && (settles || !run.controller.signal.aborted)) {
      this.state.set({ ...operation, ...patch })
      if (settles) {
        // Reread the disk now so onRelease learns the outcome even when no client is watching.
        void this.status(false).catch(() => {})
        const releaseChanged = patch.phase === 'succeeded' || operation.kind === 'remove'
        releaseChangeListeners.forEach((listener) => listener(this.agent, releaseChanged))
      }
    }
  }

  private async runInstall(run: Run): Promise<void> {
    const deadline = AbortSignal.timeout(DEADLINE_MS)
    const signal = AbortSignal.any([run.controller.signal, deadline])
    // The release chats ran before this install; they may still be running it.
    const before = (await this.facts?.read.catch(() => null)) ?? null
    const previous = this.runtime.refreshPin ? (before?.installedVersion ?? null) : null
    // Recorded before it is published, and even when another install replaced this one's operation.
    const finish = (
      patch: Partial<ManagedRuntimeOperation> & Pick<ManagedRuntimeOperation, 'phase'>
    ) => {
      void this.autoUpdater.ended(run, 'install', patch.phase)
      this.publish(run, patch)
    }
    try {
      if (this.runtime.noteInstalled) {
        this.readReleases()
      }
      await this.runtime.refreshPin?.(signal)
      const pin = this.runtime.pin()
      if (!pin) {
        throw new Error(unavailableText(this.runtime.label))
      }
      this.publish(run, { totalBytes: pin.archiveBytes })
      await installRuntimeRelease({
        agent: this.agent,
        runtime: this.runtime,
        root: this.root,
        pin,
        fetcher: this.deps.fetcher,
        ...this.autoUpdater.installOptions(run),
        signal,
        publish: (patch) => this.publish(run, patch),
        commit: () => {
          run.committed = true
        }
      })
      if (this.runtime.refreshPin) {
        await this.reclaimOlderThan(pin.version, previous)
      }
      finish({ phase: 'succeeded' })
    } catch (error) {
      if (run.committed) {
        console.warn(`[managed-runtime] ${this.agent} installed; staging not removed:`, error)
        finish({ phase: 'succeeded' })
      } else if (run.controller.signal.aborted) {
        finish({ phase: 'cancelled' })
      } else {
        this.autoUpdater.failed(run, error)
        const text = installFailureText(this.runtime.label, error, deadline)
        const failure = deadline.aborted ? null : installFailureForClients(error)
        finish({
          phase: 'failed',
          error: this.autoUpdater.failureText(text, before),
          ...(failure && { failure })
        })
      }
    } finally {
      run.unwatch?.()
      this.running = this.running === run ? null : this.running
    }
  }

  private async runRemove(run: Run): Promise<void> {
    try {
      await this.deps.fence(() => rm(this.root, { recursive: true, force: true }))
      this.noteInstalled(null, true)
      await this.autoUpdater.forget().catch(() => undefined)
      this.publish(run, { phase: 'succeeded' })
    } catch (error) {
      const message = errorMessage(error)
      this.publish(run, { phase: 'failed', error: message })
    } finally {
      this.running = this.running === run ? null : this.running
    }
  }

  private async reclaim(): Promise<void> {
    const { pin, release, unreadable } = this.readReleases()
    if (!unreadable || (release && (pin === null || release.current))) {
      this.deps.onRelease?.(release?.folder ?? null)
    }
    if (unreadable) {
      // Unknown active release means no release is provably stale.
      console.warn(`[managed-runtime] ${this.agent} releases unreadable; not reclaiming this run`)
      return
    }
    // Keep the repair target across restarts until the user removes or replaces it.
    const repair = !release && this.runtime.noteInstalled ? this.noted : null
    await this.reclaimOlderThan(
      release?.version ?? repair ?? null,
      repair ? `${repair}${RUNTIME_REPAIR_SUFFIX}` : null
    )
  }

  /** Keep the release launches resolve to and the one running chats may still use. */
  private async reclaimOlderThan(current: string | null, previous: string | null): Promise<void> {
    const keep = [current, previous].filter((version) => version !== null)
    const failed = await reclaimRuntimeReleases(this.root, keep).catch((error: unknown) => [
      String(error)
    ])
    if (failed.length > 0) {
      console.warn(`[managed-runtime] old ${this.agent} releases not removed:`, failed)
    }
  }
}
