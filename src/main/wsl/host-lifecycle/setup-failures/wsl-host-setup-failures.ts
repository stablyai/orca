/**
 * Distros whose WSL host last failed to set up or to take their move, kept across launches. While
 * one still has bridge projects the bridge stays online: offline, they would have no files, no Git
 * and no way to move.
 */
import { join } from 'node:path'
import type { WslHostFailureReason } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'
import type { WslHostAddResult } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  WSL_BRIDGE_HOLD_REASON_VALUES,
  type WslBridgeHoldReason,
  type WslMoveLeftReason,
  type WslMoveStoppedReason
} from '#shared/remote-runtime/wsl-hosts/wsl-bridge-hold-reason'
import type { WslMoveRowRef } from '#shared/wsl-move/wsl-move-driver-types'
import type { WslBridgeHoldDetails } from '#shared/wsl-move/wsl-move-unverifiable-reason'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { sshFailureChain } from '../../../managed-server/install/orcad-remote-context'
import { wslDistroHolderKey } from '../../discovery/wsl-distro-holder-record'
import { WslDistroVersion1Error } from '../../discovery/wsl-distro-unsupported'
import { wslHostAddFailureReason } from '../wsl-host-failure-note'
import { isSleptFailure, wslHostFailureReason } from './wsl-host-failure-reason'
import { wslBridgeOffline, type WslBridgeOfflineRoot } from '../wsl-bridge-offline'
import { confirmedRunning, onlyRegistered } from './wsl-host-setup-distro-checks'
import {
  ALL_MOVES,
  detailsOf,
  driveKey,
  heldProjectDistros,
  isMoveKey,
  isThisRun,
  knownIn,
  leftKey,
  lostKey,
  moveKey,
  openWorkKey,
  pathsOf,
  reasonsOf,
  savedDetails,
  type ThisRun,
  UNREADABLE,
  userCheckKey,
  userMoveKey
} from './wsl-host-setup-hold-entries'
import { readWslHostSetupFailures, writeWslHostSetupFailures } from './wsl-host-setup-failures-file'
import { holdWslBridgeOnlineForSetup, wslBridgeOfflineState } from '../wsl-bridge-offline-rollout'

const FILE_NAME = 'wsl-host-setup-failures.json'
const SAVE_WAIT_MS = 3000

/** Add refusals before any connect. Not WSL 1: its projects are offered the conversion instead. */
const LASTING_REFUSALS: ReadonlySet<string> = new Set([
  'unsupported-distro',
  'ssh-managed',
  'server-files-missing'
])

/** Stopped, ended, switched off, or a server is there and may answer later: no failed setup. */
const NEVER_HOLDS: ReadonlySet<WslHostFailureReason> = new Set([
  'distro_stopped',
  'distro_missing',
  'interrupted',
  'contact_lost',
  'wsl_not_ready',
  'install_locked',
  'switched_off',
  'no_host',
  'not_connected',
  'no_answer',
  'destination_changed',
  'update_waiting'
])

/** False for a failure that passes by itself, so a held bridge would outlive it. */
export function wslHostFailureHolds(reason: WslHostFailureReason): boolean {
  return !NEVER_HOLDS.has(reason)
}

/** Why the host can't take its projects; a reason only a newer build knows holds as well. */
type Hold = (
  | { reason: WslBridgeHoldReason; paths?: readonly string[] }
  | { reasons: readonly unknown[]; details?: WslBridgeHoldDetails }
) &
  ThisRun

export type WslHostSetupAttempt = {
  /** An Add: no host is saved yet, even if its server came up. */
  adding?: boolean
  /** False once the user turned hosts off, removed this one or has it connected after all. */
  stillWanted?: () => boolean | Promise<boolean>
}

/** The projects on the bridge now, other than `except`. */
export type WslBridgeProjectRoots = (
  except?: readonly WslMoveRowRef[]
) => readonly WslBridgeOfflineRoot[]

class WslHostSetupFailures {
  private readonly path: string
  private failed = new Map<string, unknown>()
  /** Hosts that came up this run: losing the connection later is no failed setup. */
  private readonly cameUp = new Set<string>()
  private readonly latest = new Map<string, object>()
  private readonly passes = new Map<string, number>()
  private writing: Promise<void> = Promise.resolve()
  private readonly loaded: Promise<void>

  constructor(
    userDataPath: string,
    private readonly projectRoots: WslBridgeProjectRoots
  ) {
    this.path = join(userDataPath, FILE_NAME)
    this.loaded = this.load()
  }

  async holdBridge(): Promise<boolean> {
    await this.loaded
    return this.holds([...this.failed.keys()])
  }

  /** For telemetry: closed-list reasons only, of what holds the bridge or would. */
  async holdReasons(): Promise<WslBridgeHoldReason[]> {
    await this.loaded
    const reasons = new Set((await this.holding()).flatMap(reasonsOf))
    return WSL_BRIDGE_HOLD_REASON_VALUES.filter((reason) => reasons.has(reason))
  }

  async holdDetails(): Promise<WslBridgeHoldDetails> {
    await this.loaded
    return detailsOf(...(await this.holding()))
  }

  private async holding(): Promise<unknown[]> {
    const entries: unknown[] = []
    for (const [key, entry] of this.failed) {
      if (await this.holds([key])) {
        entries.push(entry)
      }
    }
    return entries
  }

  async noteFailed(
    distro: string,
    reason: WslHostFailureReason,
    adding: boolean,
    counts: () => Promise<boolean>
  ): Promise<void> {
    const key = wslDistroHolderKey(distro)
    if (!adding && this.cameUp.has(key)) {
      return
    }
    const isLatest = this.begin(key)
    // Asked before any wait: a failed Add lets go of its distro next.
    const [counted] = await Promise.all([counts(), this.loaded])
    if (!counted || !isLatest()) {
      return
    }
    await this.keep(key, { reason })
  }

  /** `unread`: the distros whose saved move this build can't read, or every one. */
  async noteMovesRead(unread: ReadonlySet<string> | 'all'): Promise<void> {
    if (unread === 'all') {
      await this.keep(ALL_MOVES, { reason: 'move_state_unreadable' })
      return
    }
    const newer = new Set([...unread].map(moveKey))
    for (const key of newer) {
      await this.addReason(key, 'move_state_newer')
    }
    await this.drop([ALL_MOVES])
    for (const key of this.failed.keys()) {
      if (key.startsWith('move:') && !newer.has(key)) {
        await this.dropReason(key, 'move_state_newer')
      }
    }
  }

  async drop(keys: readonly string[]): Promise<void> {
    await this.loaded
    await this.remove(keys)
  }

  /** Before any wait, as `put`: another answer's entry must not go with it. */
  private async remove(keys: readonly string[]): Promise<void> {
    if (keys.filter((key) => this.failed.delete(key)).length > 0) {
      // The launch waits for this too.
      await withTimeout(this.save(), SAVE_WAIT_MS, undefined)
    }
  }

  /** Counted before any wait, so a failure still being checked sees it. */
  notePass(distro: string): void {
    this.passes.set(wslDistroHolderKey(distro), this.passed(distro) + 1)
  }

  passed(distro: string): number {
    return this.passes.get(wslDistroHolderKey(distro)) ?? 0
  }

  hasProjects(distro: string, except: readonly WslMoveRowRef[]): boolean {
    const roots = () => this.projectRoots(except)
    return heldProjectDistros(this.failed, [wslDistroHolderKey(distro)], roots).size > 0
  }

  async keep(key: string, hold: Hold): Promise<void> {
    await this.loaded
    await this.put(key, hold)
  }

  /** Sets the entry before any wait, so a caller may build `hold` from the one there. */
  private async put(key: string, hold: Hold): Promise<void> {
    // A saved move is told again after its last project left another way.
    if (isMoveKey(key) && this.projectDistros([key]).size === 0) {
      return
    }
    // Told again with every change to any distro's move: only news is written.
    const news = (entry: unknown): string =>
      JSON.stringify([reasonsOf(entry), pathsOf(entry), isThisRun(entry), detailsOf(entry)])
    const told = news(this.failed.get(key)) === news(hold)
    if (!told) {
      this.failed.set(key, { at: Date.now(), ...hold, details: savedDetails(hold).details })
    }
    // Saved first, for a crash right after; a stuck disk must keep neither the bridge nor a dialog.
    await withTimeout(told ? this.writing : this.save(), SAVE_WAIT_MS, undefined)
    // The registry read takes a moment: the hold may have ended meanwhile.
    if (wslBridgeOffline() && (await this.holds([key])) && this.failed.has(key)) {
      holdWslBridgeOnlineForSetup()
    }
  }

  /** Orca no longer tries this distro, so nothing would end the hold later. */
  async endWithRun(distro: string): Promise<void> {
    await this.loaded
    const moveHold = reasonsOf(this.failed.get(moveKey(distro)))
    // Any other reason there says the move itself fails, so a click couldn't bring the projects back.
    const passes =
      moveHold.length > 0 && moveHold.every((reason) => reason === 'window_unavailable')
    const saved = [openWorkKey(distro), ...(passes ? [moveKey(distro)] : [])].flatMap((key) => {
      const entry = this.failed.get(key)
      return entry === undefined || isThisRun(entry) ? [] : [[key, entry] as const]
    })
    for (const [key, entry] of saved) {
      this.failed.set(key, { ...entry, thisRun: true })
    }
    if (saved.length > 0) {
      await this.save()
    }
  }

  /** Whether the next launch goes offline again, as far as holds tell. */
  async holdsThisRunOnly(): Promise<boolean> {
    await this.loaded
    const saved = [...this.failed].flatMap(([key, entry]) => (isThisRun(entry) ? [] : [key]))
    return saved.length < this.failed.size && !(await this.holds(saved))
  }

  /** A result for the whole distro says anew what a damaged file no longer can. */
  async noteKnown(distro: string): Promise<void> {
    await this.loaded
    const unreadable = this.failed.get(UNREADABLE)
    const known = knownIn(unreadable)
    const key = wslDistroHolderKey(distro)
    if (unreadable === undefined || known.includes(key)) {
      return
    }
    this.failed.set(UNREADABLE, { ...unreadable, known: [...known, key] })
    // Without the registry: a distro uninstalled now may be back at the next launch.
    if (this.projectDistros([UNREADABLE]).size === 0) {
      this.failed.delete(UNREADABLE)
    }
    await this.save()
  }

  /** `refused`: can't be opened at their drive paths; else they passed that check. */
  async noteDrivePaths(distro: string, paths: readonly string[], refused: boolean): Promise<void> {
    await this.loaded
    const key = driveKey(distro)
    const known = pathsOf(this.failed.get(key))
    const now = refused
      ? [...new Set([...known, ...paths])]
      : known.filter((path) => !paths.includes(path))
    await (now.length > 0
      ? this.put(key, { reason: 'drive_not_convertible', paths: now })
      : this.remove([key]))
  }

  async addReason(key: string, reason: WslBridgeHoldReason): Promise<void> {
    await this.loaded
    const entry = this.failed.get(key)
    await this.put(key, {
      reasons: [...new Set([...reasonsOf(entry), reason])],
      ...savedDetails(entry)
    })
  }

  async dropReason(key: string, passed: WslBridgeHoldReason): Promise<void> {
    await this.loaded
    const entry = this.failed.get(key)
    const reasons = reasonsOf(entry)
    const left = reasons.filter((reason) => reason !== passed)
    if (left.length === 0) {
      await this.remove([key])
    } else if (left.length < reasons.length) {
      this.failed.set(key, { at: Date.now(), reasons: left, ...savedDetails(entry) })
      await withTimeout(this.save(), SAVE_WAIT_MS, undefined)
    }
  }

  async noteSetUp(distro: string): Promise<void> {
    const key = wslDistroHolderKey(distro)
    this.cameUp.add(key)
    const isLatest = this.begin(key)
    await this.loaded
    if (isLatest() && this.failed.delete(key)) {
      await this.save()
    }
  }

  /** A newer result for the distro replaces one still being checked. */
  private begin(key: string): () => boolean {
    const mine = {}
    this.latest.set(key, mine)
    return () => this.latest.get(key) === mine
  }

  private projectDistros(keys: readonly string[]): ReadonlySet<string> {
    return heldProjectDistros(this.failed, keys, this.projectRoots)
  }

  private async holds(keys: readonly string[]): Promise<boolean> {
    const held = this.projectDistros(keys)
    // Still about every distro: the projects couldn't be read, so there is no name to look up.
    if (held.has(UNREADABLE) || held.has(ALL_MOVES)) {
      return true
    }
    return held.size > 0 && (await onlyRegistered(held)).size > 0
  }

  private save(): Promise<void> {
    this.writing = this.writing.then(() =>
      writeWslHostSetupFailures(
        this.path,
        new Map([...this.failed].filter(([, entry]) => !isThisRun(entry)))
      )
    )
    return this.writing
  }

  private async load(): Promise<void> {
    const saved = await readWslHostSetupFailures(this.path)
    this.failed =
      saved ?? new Map([[UNREADABLE, { at: Date.now(), reason: 'failures_unreadable' }]])
  }
}

/** Set by desktop main's launch on Windows, the one process whose bridge goes offline. */
let failures: WslHostSetupFailures | null = null

/** Resolves to whether a host that failed before still has bridge projects; touches no distro. */
export function loadWslHostSetupFailures(
  userDataPath: string,
  projectRoots: WslBridgeProjectRoots
): () => Promise<boolean> {
  const loading = new WslHostSetupFailures(userDataPath, projectRoots)
  failures = loading
  return () => loading.holdBridge()
}

export async function noteWslHostSetUp(distro: string): Promise<void> {
  await failures?.noteSetUp(distro)
}

/** Orca's own move of this distro doesn't get through, though its host may be up. */
export async function noteWslMoveStopped(
  distro: string,
  reason: WslMoveStoppedReason
): Promise<void> {
  if (reason === 'window_unavailable' || reason.endsWith('_failing')) {
    // Says nothing about an earlier failure, which only a finished move ends.
    await failures?.addReason(moveKey(distro), reason)
    return
  }
  await failures?.keep(moveKey(distro), { reason })
}

/** Since its failed tries a check of everything left got through, or `moved`: a move did. */
export async function noteWslMoveNotFailing(distro: string, moved: boolean): Promise<void> {
  await failures?.dropReason(moveKey(distro), 'checks_keep_failing')
  if (moved) {
    await failures?.dropReason(moveKey(distro), 'keeps_failing')
  }
}

/** Orca never tries a distro the user answered, so nothing else would tell. */
export async function noteWslUserMoveFailed(distro: string, started: boolean): Promise<void> {
  await failures?.keep((started ? userMoveKey : userCheckKey)(distro), {
    reason: 'user_move_failed'
  })
}

export async function noteWslDriveConversion(
  distro: string,
  paths: readonly string[],
  refused: boolean
): Promise<void> {
  await failures?.noteDrivePaths(distro, paths, refused)
}

export async function noteWslMoveLeftBehind(
  distro: string,
  reasons: readonly WslMoveLeftReason[],
  details: WslBridgeHoldDetails = {},
  whole = true
): Promise<void> {
  await failures?.keep(leftKey(distro), { reasons: reasons.toSorted(), details })
  if (whole) {
    await failures?.noteKnown(distro)
  }
}

/**
 * Whether a project of the distro other than `except` is still on the bridge, asked as a launch asks
 * before it goes offline: a drive Windows didn't answer for, or a list that can't be read, counts.
 */
export function wslBridgeProjectsLeft(distro: string, except: readonly WslMoveRowRef[]): boolean {
  return failures?.hasProjects(distro, except) ?? true
}

/** Nothing of the distro is left for a move to take. */
export async function noteWslMoveFinished(distro: string): Promise<void> {
  const keys = [moveKey, leftKey, lostKey, openWorkKey, userMoveKey, userCheckKey]
  await failures?.drop(keys.map((key) => key(distro)))
  await failures?.noteKnown(distro)
}

/** Until the move finishes. `thisRun`: until Orca restarts, for a distro it doesn't try itself. */
export async function noteWslMoveOpenWork(
  distro: string,
  reasons: readonly WslMoveStoppedReason[],
  thisRun = false,
  details: WslBridgeHoldDetails = {}
): Promise<void> {
  const hold = { reasons: reasons.toSorted(), details, ...(thisRun ? { thisRun } : {}) }
  await failures?.keep(openWorkKey(distro), hold)
}

export async function noteWslMoveOpenWorkGone(distro: string): Promise<void> {
  await failures?.drop([openWorkKey(distro)])
}

/** Orca waits for the user with this distro: what only kept its own move waiting ends with the run. */
export async function noteWslMoveLeftToUser(distro: string): Promise<void> {
  await failures?.endWithRun(distro)
}

/** The bridge is back only until Orca restarts. */
export async function wslBridgeHeldThisRunOnly(): Promise<boolean> {
  return wslBridgeOfflineState() === 'setup_hold' && ((await failures?.holdsThisRunOnly()) ?? false)
}

/** Beside what an earlier move left, which a check alone may not end. */
export async function noteWslMoveGivenBack(distro: string): Promise<void> {
  await failures?.addReason(leftKey(distro), 'left_given_back')
}

/** A check leaves nothing behind: what stayed for Git, or was given back, moves with a click now. */
export async function noteWslMoveReady(distro: string): Promise<void> {
  failures?.notePass(distro)
  // First: it must not end what fails right after this check.
  await failures?.drop([userCheckKey(distro)])
  await failures?.dropReason(leftKey(distro), 'left_git_unreadable')
  await failures?.dropReason(leftKey(distro), 'left_given_back')
}

/** How many checks of the whole distro passed in this run. */
export function wslMoveChecksPassed(distro: string): number {
  return failures?.passed(distro) ?? 0
}

/** Apart from the others, as only this one ends once the user declines the move themselves. */
export async function noteWslMoveStateLost(distro: string, lost: boolean): Promise<void> {
  const key = lostKey(distro)
  await (lost ? failures?.keep(key, { reason: 'move_state_lost' }) : failures?.drop([key]))
}

export async function noteWslMovesRead(unread: ReadonlySet<string> | 'all'): Promise<void> {
  await failures?.noteMovesRead(unread)
}

export async function wslBridgeHoldReasons(): Promise<WslBridgeHoldReason[]> {
  return (await failures?.holdReasons()) ?? []
}

export async function wslBridgeHoldDetails(): Promise<WslBridgeHoldDetails> {
  return (await failures?.holdDetails()) ?? {}
}

/** A connect's or an Add's final error, after its own second tries. */
export async function noteWslHostSetupError(
  distro: string,
  error: unknown,
  { adding = false, stillWanted = () => true }: WslHostSetupAttempt
): Promise<void> {
  const reason = wslHostFailureReason(error)
  const wsl1 = sshFailureChain(error).some((node) => node instanceof WslDistroVersion1Error)
  if (wsl1 || isSleptFailure(error) || !wslHostFailureHolds(reason)) {
    return
  }
  await failures?.noteFailed(distro, reason, adding, async () => {
    const [wanted, running] = await Promise.all([stillWanted(), confirmedRunning(distro)])
    return wanted && running
  })
}

/** An Add refused before it connected; a failed connect is heard as its error. */
export function noteWslHostAddResult(distro: string, result: WslHostAddResult): WslHostAddResult {
  if (!result.ok && LASTING_REFUSALS.has(result.kind)) {
    const reason = wslHostAddFailureReason(result)
    const key = wslDistroHolderKey(distro)
    void failures?.noteFailed(
      distro,
      reason,
      true,
      async () => (await onlyRegistered(new Set([key]))).size > 0
    )
  }
  return result
}
