import { app, shell } from 'electron'
import { dirname, join } from 'node:path'
import { errorMessage } from '#shared/errors/error-message'
import type {
  KeepChangesAction,
  KeepChangesProblem,
  KeepChangesSnapshot,
  KeepChangesStep
} from '#shared/updater/keep-changes-update'
import type { SourceBuild } from '#shared/updater/source-build'
import { applyNext } from './apply-commit'
import { watchCommits, watchConflict } from './update-watch'
import { lastLine, pathExists } from './git-commands'
import { KeepChangesStop } from './keep-changes-stop'
import { compareWithSource, prepareUpdate, sourceMatches, type SourceChange } from './carry-commits'
import type { OwnCommit } from './own-commits'
import {
  assertCanPackage,
  assertPackagedApp,
  assertBuildStopped,
  packageUpdate
} from './package-update'
import { assertCanSwitchTo } from './switch-compatibility'
import { confirmOpened, readSwitchResult, removeApp, scheduleSwitch } from './switch-app'
import {
  createJob,
  discardUpdateFolder,
  packagedAppPath,
  pickSourceFolder,
  readyStatus,
  updatesFolder
} from './update-folder'
import { awaitsSwitch, EMPTY_STATE, UpdateStateFile, type Job, type Saved } from './update-state'

type KeepChangesHost = {
  source: SourceBuild
  publish: (snapshot: KeepChangesSnapshot) => void
  /** Other processes of this app, which a switch would pull out from under them. */
  otherInstances: () => Promise<number[]>
  quitForSwitch: () => Promise<void>
}

const switchFolder = (): string => join(app.getPath('userData'), 'keep-changes-switch')
const logPath = (): string => join(app.getPath('userData'), 'keep-changes-build.log')
const buildPidPath = (): string => join(app.getPath('userData'), 'keep-changes-build.pid')
const appBundlePath = (): string => dirname(dirname(dirname(process.execPath)))

/** Moves a self-built app to a new release: apply the user's commits, package, then switch. */
class KeepChangesUpdate {
  private saved: Saved = EMPTY_STATE
  private readonly file = new UpdateStateFile(
    join(app.getPath('userData'), 'keep-changes-update.json')
  )
  private readonly ready: Promise<void>
  private run: { abort: AbortController; done: Promise<void> } | null = null
  private stopWatching: (() => void) | undefined
  private continuedConflict = false

  constructor(private readonly host: KeepChangesHost) {
    this.ready = this.restore()
    app.on('will-quit', () => {
      this.stopWatching?.()
      this.run?.abort.abort()
    })
  }

  async snapshot(): Promise<KeepChangesSnapshot> {
    await this.ready
    return this.currentSnapshot()
  }

  async act(action: KeepChangesAction): Promise<void> {
    await this.ready
    if (this.saved.status.phase === 'switching') {
      throw new KeepChangesStop('switch-failed')
    }
    switch (action.type) {
      case 'start':
        return this.start(action.version)
      case 'continue':
        return this.continue(action.withoutUncommitted === true)
      case 'choose-source':
        return this.chooseSource()
      case 'cancel':
        return this.cancel()
      case 'switch':
      case 'go-back':
        return this.switchTo(action.type === 'go-back')
      case 'finish':
        return this.finish()
      case 'show-folder':
        if (this.saved.job) {
          await shell.openPath(this.saved.job.folder)
        }
        return
      case 'show-log':
        shell.showItemInFolder(logPath())
    }
  }

  private currentSnapshot(): KeepChangesSnapshot {
    const { status, previous } = this.saved
    return { status, previousVersion: previous?.version ?? null }
  }

  private update(patch: Partial<Saved>): void {
    this.saved = { ...this.saved, ...patch }
    this.file.write(this.saved)
    this.host.publish(this.currentSnapshot())
    this.watch()
  }

  private updateJob(patch: Partial<Job>): Job {
    if (!this.saved.job) {
      throw new Error('No update is in progress')
    }
    const job = { ...this.saved.job, ...patch }
    this.update({ job })
    return job
  }

  private step(step: KeepChangesStep): void {
    const { job, status } = this.saved
    if (job) {
      const startedAt = status.phase === 'working' ? status.startedAt : Date.now()
      this.update({ status: { phase: 'working', version: job.version, step, startedAt } })
    }
  }

  private stop(
    problem: KeepChangesProblem,
    details?: string[],
    logPath?: string,
    switching?: { version: string; wentBack: boolean }
  ): void {
    const { job } = this.saved
    this.update({
      status: {
        phase: 'stopped',
        version: switching?.version ?? job?.version ?? app.getVersion(),
        problem,
        ...(details ? { details } : {}),
        ...(logPath ? { logPath } : {}),
        ...(switching ? { switching: switching.wentBack ? 'go-back' : 'switch' } : {}),
        ...(job?.commits ? { source: { folder: job.folder, checkout: job.checkout } } : {})
      }
    })
  }

  private async restore(): Promise<void> {
    this.saved = await this.file.read()
    const { previous, pendingSwitch } = this.saved
    if (previous && !(await pathExists(previous.path))) {
      this.saved.previous = null
    }
    if (pendingSwitch) {
      await this.settleSwitch(pendingSwitch)
      return
    }
    const startsOver = await this.followRunningApp()
    const { phase } = this.saved.status
    if (startsOver && phase !== 'idle') {
      this.stop('outdated')
    } else if (phase === 'working' || phase === 'switching') {
      this.stop('interrupted')
    } else if (phase === 'ready') {
      if (await this.isPackageCurrent()) {
        this.watch()
      }
    } else {
      this.watch()
    }
  }

  private newJob(version: string, checkout = this.host.source.checkout): Job {
    return createJob(version, app.getVersion(), checkout)
  }

  /** The user can package their own app again while an update waits. True when that ends the update. */
  private async followRunningApp(): Promise<boolean> {
    const { job } = this.saved
    const running = app.getVersion()
    if (job && job.app !== running && job.builtVersion !== running) {
      const { checkout } = this.host.source
      if (checkout !== job.checkout) {
        await discardUpdateFolder(job, buildPidPath())
        this.saved.job = this.newJob(job.version)
        return true
      }
      this.saved.job = { ...job, app: running, withoutUncommitted: false }
    }
    return false
  }

  /** The first window of either app reads the snapshot, which is what proves that it opened. */
  private async settleSwitch(pending: NonNullable<Saved['pendingSwitch']>): Promise<void> {
    const result = await readSwitchResult(switchFolder())
    if (app.getVersion() !== pending.version) {
      const failed = result === 'new-version-failed' ? 'new-version-failed' : 'switch-failed'
      this.stop(failed, undefined, undefined, pending)
      this.update({ pendingSwitch: null })
      return
    }
    await confirmOpened(switchFolder())
    const replaced = this.saved.previous
    this.update({
      status: { phase: 'switched', version: pending.version, wentBack: pending.wentBack },
      previous: { version: pending.from, path: pending.keep },
      pendingSwitch: null
    })
    if (replaced && replaced.path !== pending.keep) {
      void removeApp(dirname(replaced.path))
    }
  }

  private async start(version: string): Promise<void> {
    if (this.run || !/^\d+\.\d+\.\d+(-rc\.\d+)?$/.test(version)) {
      return
    }
    const { job } = this.saved
    if (job?.version === version) {
      return this.continue(job.withoutUncommitted)
    }
    if (job) {
      await discardUpdateFolder(job, buildPidPath())
    }
    this.update({ job: this.newJob(version, job?.checkout), status: { phase: 'idle' } })
    this.launch()
  }

  private async continue(withoutUncommitted: boolean): Promise<void> {
    const { job, status } = this.saved
    if (this.run || status.phase === 'switching') {
      return
    }
    if (!job) {
      this.update({ status: { phase: 'idle' } })
      return
    }
    this.continuedConflict = status.phase === 'conflict'
    if (withoutUncommitted) {
      this.updateJob({ withoutUncommitted })
    }
    this.launch()
  }

  private launch(): void {
    const abort = new AbortController()
    const done = this.work(abort.signal)
      .catch((error: unknown) => {
        if (abort.signal.aborted) {
          return
        }
        if (error instanceof KeepChangesStop) {
          this.stop(error.problem, error.details, error.logPath)
        } else {
          console.error('[keep-changes] Update stopped:', error)
          this.stop('apply-failed', [lastLine(error)])
        }
      })
      .finally(() => {
        this.run = null
      })
    this.run = { abort, done }
  }

  private async work(signal: AbortSignal): Promise<void> {
    if (!this.saved.job) {
      return
    }
    this.step('checking')
    await assertBuildStopped(buildPidPath())
    let job = await this.catchUp(this.saved.job)
    if (await this.isPackaged(job)) {
      this.showReady(job)
      return
    }
    await assertCanPackage(job.folder)
    if (!job.commits) {
      job = this.updateJob(
        await prepareUpdate(job, this.host.source, signal, () => this.step('fetching'))
      )
    }
    this.step('applying')
    if (!(await this.applyAll(job.commits ?? [], signal))) {
      return
    }
    this.step('installing')
    const builtVersion = await packageUpdate(job, {
      appPath: appBundlePath(),
      logPath: logPath(),
      pidPath: buildPidPath(),
      signal,
      onBuilding: () => this.step('building')
    })
    signal.throwIfAborted()
    job = this.updateJob({ builtVersion })
    // Packaging takes minutes, long enough to commit something else.
    if (await this.isPackageCurrent()) {
      this.showReady(job)
    }
  }

  /** Brings an update that was left waiting up to date with the source, keeping resolved conflicts. */
  private async catchUp(job: Job): Promise<Job> {
    if (job.commits && (await pathExists(job.folder))) {
      const changed = await compareWithSource(job, this.host.source)
      if (!changed) {
        return job
      }
      const continues = job.commits.every(({ id }, index) => changed.commits[index]?.id === id)
      if (continues && changed.merges.length > 0) {
        throw new KeepChangesStop('merge-commits', changed.merges)
      }
      if (continues) {
        const { commits, carried } = changed
        return this.updateJob({ commits, carried, builtVersion: undefined })
      }
    }
    // Commits were rewritten or dropped, or creating the folder was cut off: start over under a new name.
    await discardUpdateFolder(job, buildPidPath())
    const { withoutUncommitted } = job
    return this.updateJob({
      ...this.newJob(job.version, job.checkout),
      withoutUncommitted,
      carried: undefined,
      headBefore: undefined,
      builtVersion: undefined
    })
  }

  private async isPackaged(job: Job): Promise<boolean> {
    return job.builtVersion !== undefined && (await pathExists(packagedAppPath(job)))
  }

  /** Never offers a package that lacks something the user has changed since. */
  private async isPackageCurrent(): Promise<boolean> {
    const { job } = this.saved
    if (!job) {
      return false
    }
    try {
      const changed = await compareWithSource(job, this.host.source)
      if (!changed) {
        return true
      }
      this.stopOutdated(changed)
    } catch (error) {
      if (error instanceof KeepChangesStop) {
        this.stop(error.problem, error.details)
      } else {
        console.error('[keep-changes] Could not compare the update with the source:', error)
        this.stop('outdated')
      }
    }
    return false
  }

  private stopOutdated({ added }: SourceChange): void {
    const missing = added.slice(-50).map(({ subject }) => subject)
    this.stop('outdated', missing)
  }

  /** False when a conflict needs someone. */
  private async applyAll(commits: OwnCommit[], signal: AbortSignal): Promise<boolean> {
    for (let index = this.saved.job?.applied ?? 0; index < commits.length; index++) {
      signal.throwIfAborted()
      const commit = commits[index]
      const result = await applyNext(
        this.saved.job ?? this.updateJob({}),
        commit.id,
        (headBefore) => this.updateJob({ headBefore })
      )
      if (result.kind === 'conflict') {
        const { job } = this.saved
        if (job) {
          this.update({
            status: {
              phase: 'conflict',
              version: job.version,
              change: commit.subject,
              files: result.files,
              folder: job.folder,
              checkout: job.checkout,
              ...(result.retried && this.continuedConflict ? { unresolved: true } : {})
            }
          })
        }
        return false
      }
      const { alreadyOfficial = [] } = this.saved.job ?? {}
      this.updateJob({
        applied: index + 1,
        headBefore: undefined,
        alreadyOfficial:
          result.kind === 'already-official'
            ? [...alreadyOfficial, commit.subject]
            : alreadyOfficial
      })
    }
    return true
  }

  /** A conflict goes on once someone has finished it, and a waiting package follows new commits. */
  private watch(): void {
    const { status, job } = this.saved
    if (job && status.phase === 'conflict') {
      this.stopWatching ??= watchConflict(job, () => {
        if (this.saved.status.phase === 'conflict' && !this.run) {
          this.launch()
        }
      })
    } else if (job && awaitsSwitch(this.saved)) {
      this.stopWatching ??= watchCommits(job, () => void this.checkNewCommits())
    } else {
      this.stopWatching?.()
      this.stopWatching = undefined
    }
  }

  private async checkNewCommits(): Promise<void> {
    const { job } = this.saved
    if (!job) {
      return
    }
    // Edits still in progress are no reason to interrupt; Switch asks about those.
    const committed = { ...job, withoutUncommitted: true }
    const changed = await compareWithSource(committed, this.host.source).catch(() => undefined)
    const packaged = await this.isPackaged(job)
    if (changed === undefined || this.run || !awaitsSwitch(this.saved)) {
      return
    }
    if (changed) {
      this.stopOutdated(changed)
    } else if (packaged && this.saved.status.phase !== 'ready') {
      this.showReady(job)
    }
  }

  private showReady(job: Job): void {
    this.update({ status: readyStatus(job) })
  }

  private async chooseSource(): Promise<void> {
    const checkout = await pickSourceFolder()
    if (checkout && this.saved.job && !this.run && this.saved.status.phase !== 'switching') {
      this.update({ job: this.newJob(this.saved.job.version, checkout) })
      this.launch()
    }
  }

  private async cancel(): Promise<void> {
    const { run } = this
    run?.abort.abort()
    await run?.done
    const { job } = this.saved
    this.update({ job: null, status: { phase: 'idle' } })
    if (job) {
      await discardUpdateFolder(job, buildPidPath())
    }
  }

  /** Closes the card. A stopped or finished update stays on disk and can still be continued. */
  private async finish(): Promise<void> {
    const { status, job } = this.saved
    if (this.run || status.phase === 'switching') {
      return
    }
    if (job && (status.phase === 'switched' || job.builtVersion === app.getVersion())) {
      this.update({ job: null, status: { phase: 'idle' } })
      await discardUpdateFolder(job, buildPidPath())
    } else {
      this.update({ status: { phase: 'idle' } })
    }
  }

  private async switchTo(wentBack: boolean): Promise<void> {
    const job = wentBack ? null : this.saved.job
    const target = wentBack
      ? this.saved.previous
      : job?.builtVersion && {
          path: packagedAppPath(job),
          version: job.builtVersion
        }
    if (this.run || !target) {
      throw new KeepChangesStop('switch-failed')
    }
    if (job && (!(await this.isPackageCurrent()) || this.saved.job !== job)) {
      throw new KeepChangesStop('outdated')
    }
    if (this.run || this.saved.status.phase === 'switching') {
      throw new KeepChangesStop('switch-failed')
    }
    const { path: newAppPath, version } = target
    this.update({ status: { phase: 'switching', version } })
    const keep = join(updatesFolder(), `previous-${Date.now().toString(36)}`, 'Orca.app')
    try {
      await assertPackagedApp(newAppPath, version)
      await assertCanSwitchTo(newAppPath)
      if ((await this.host.otherInstances()).length > 0) {
        throw new KeepChangesStop('other-instances')
      }
      this.update({
        pendingSwitch: { version, keep, from: app.getVersion(), wentBack }
      })
      await this.file.flush()
      await scheduleSwitch({
        appPath: appBundlePath(),
        newAppPath,
        keepPath: keep,
        stateFolder: switchFolder(),
        beforeLaunch: async () => {
          if (job && (this.saved.job !== job || !(await sourceMatches(job, this.host.source)))) {
            throw new KeepChangesStop('outdated')
          }
        },
        onGaveUp: () => {
          this.stop('switch-failed', undefined, undefined, { version, wentBack })
          this.update({ pendingSwitch: null })
        }
      })
    } catch (error) {
      const stop = error instanceof KeepChangesStop ? error : null
      this.stop(
        stop?.problem ?? 'switch-failed',
        stop ? stop.details : [errorMessage(error)],
        undefined,
        stop?.problem === 'outdated' ? undefined : { version, wentBack }
      )
      this.update({ pendingSwitch: null })
      // The window saved itself for a restart; rejecting lets it carry on.
      throw error
    }
    await this.host.quitForSwitch()
  }
}

let instance: KeepChangesUpdate | null = null

export function keepChangesUpdate(host: KeepChangesHost): KeepChangesUpdate {
  return (instance ??= new KeepChangesUpdate(host))
}
