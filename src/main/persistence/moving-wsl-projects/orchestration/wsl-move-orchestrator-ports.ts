/** What the move orchestrator reads and drives, so tests and production share one shape. */
import type {
  WslMovePreview,
  WslMoveRefusal,
  WslMoveRequest,
  WslMoveResult
} from '#shared/wsl-move/wsl-move-driver-types'
import type {
  WslHostFailedStep,
  WslHostHang,
  WslHostWslError,
  WslHostFailureReason,
  WslSharedServerKind
} from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'
import type { WslMoveInitiator } from '#shared/wsl-move/wsl-move-cutover'
import type { WslMoveNewHostRelease } from '../cutover-recovery/wsl-move-new-host-release'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorTrigger
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import type { WslMoveFinishedMove } from '../quiescence/wsl-move-moved-distro-check'
import type { WslMovedDistroVerdict } from './wsl-move-orchestrator-external-transitions'

/** The sidecar's read; `unreadable` may hide a decline, so nothing moves on its own or saves. */
export type WslMoveOrchestratorLoad =
  | { kind: 'missing' }
  | {
      kind: 'readable'
      records: Map<string, WslMoveOrchestratorRecord>
      unknownKeys: ReadonlySet<string>
      /** An unparseable file was set aside and the distros it may have declined are not listed yet. */
      holdDistrosOnceListed?: boolean
    }
  | { kind: 'unreadable' }

/** `droppingLostHold`: the answer may drop a `stateLost` hold, so only proven-local drives count. */
export type WslMoveInUseCheck = { droppingLostHold?: boolean }

export type WslMoveHostReadiness =
  | 'ready'
  | 'not-running'
  | 'unverifiable'
  // Left alone (removed, declined): nothing went wrong.
  | 'failed'
  // Left alone, as the user disconnected it or turned Connect on launch off.
  | 'kept-disconnected'
  // `setupError`: adding or connecting it was tried and may work later; the error's own text.
  // `maybeStopped`: the distro isn't proven to run past the failure, so a stop may have caused it.
  // `slept`: the computer slept during it, so the failure says nothing about the host.
  | {
      failed: WslHostFailureReason
      setupError?: string
      step?: WslHostFailedStep
      hang?: WslHostHang
      wslError?: WslHostWslError
      sharedServer?: WslSharedServerKind
      maybeStopped?: true
      slept?: true
    }

/**
 * `away`: Orca's own move may start. Otherwise why not: recent input with the window shown,
 * an idle time the OS couldn't give, the computer just woke (its idle time can't be trusted), or a
 * phone connected through another computer would lose the project (or the phones can't be read).
 */
export type WslMovePresence =
  | 'away'
  | 'active'
  | 'idle-unreadable'
  | 'resumed'
  | 'relayed-phone'
  | 'relayed-phone-unreadable'

/** A row that is not a state change: a move waiting for the user, or its notice shown or seen. */
export type WslMoveOrchestratorEvent =
  | { kind: 'away-wait'; presence: Exclude<WslMovePresence, 'away'> }
  | { kind: 'notice-shown' }
  | { kind: 'notice-seen' }
  | { kind: 'host-unverified' }
  | { kind: 'distro-stopped' }
  | { kind: 'host-kept-disconnected' }
  | {
      kind: 'host-failed'
      reason: WslHostFailureReason
      step?: WslHostFailedStep
      hang?: WslHostHang
      wslError?: WslHostWslError
      sharedServer?: WslSharedServerKind
    }
  | { kind: 'backoff-over-a-day' }
  | { kind: 'still-parked' }

/** A move's result, and whether it paused the user's terminals (only that spends an attempt). */
export type WslMoveStartResult = WslMoveResult & { paused?: true }

/**
 * The newest move, when unfinished: `in-doubt`, its host must say whether it committed;
 * `finish-pending`, it did, and the next start finishes it here.
 */
export type WslMoveUnsettledMove = 'in-doubt' | 'finish-pending'

export type WslMoveOrchestratorPorts = {
  now: () => number
  appVersion: string
  /** Kill switches for automatic starts (env, rollout); explicit user actions still run. */
  autoMoveEnabled: () => boolean
  /** Stage 2: wakes may start a move of the user's bridge projects. Stage 1: only their own act. */
  autoMovesBridgeProjects: () => boolean
  /**
   * Readies the distro's host for an automatic step, only if the distro is confirmed running:
   * connects or adds its host then, and never boots it. A failed running-distro read is
   * `unverifiable`, never `not-running`: losing contact is no evidence either way.
   * `nobodyActed`: a host set not to connect at launch is left alone too. False only when the user
   * opens a project while their own move waits; for Orca's own, that asks for no move.
   * `connectOnly` (settling an earlier move): a distro without a host gets none and, when nobody
   * acted, a host stopped idle or waiting for an update is left alone as well.
   */
  prepareHost: (
    distro: string,
    stillWanted: () => boolean,
    nobodyActed: boolean,
    connectOnly?: boolean
  ) => Promise<WslMoveHostReadiness>
  /** The user's Remove of the distro's host has not proven its server stopped. */
  hostRemovalPending: (distro: string) => boolean | Promise<boolean>
  /** Whether a move could still take a project after this check or move; true when unsure. */
  leavesProjects: (distro: string, result: WslMovePreview | WslMoveResult) => boolean
  /** Whether the distro has a WSL host record or bridge projects; a distro with neither is pruned. */
  isDistroInUse: (distro: string, check?: WslMoveInUseCheck) => boolean | Promise<boolean>
  /**
   * Whether a move could have anything to take, finish or report, from this computer's records;
   * never contacts the distro. True when they can't say.
   */
  mayHaveWork: (distro: string) => Promise<boolean>
  /** Whether a project here is known to be the distro's and unmoved; false when unsure. */
  hasUnmovedProject: (distro: string) => boolean
  /** Whether the distro still has a WSL host record; never connects. */
  hasHost: (distro: string) => boolean | Promise<boolean>
  /** Whether the distro's host connection is ready now; never connects. Gates timer steps. */
  isHostReady: (distro: string) => boolean
  /**
   * Whether the user is away (idle a while, or the window hidden): Orca's own move sleeps their
   * terminals, so it starts only then, and not while it would take projects from a relayed phone.
   * Cheap, no subprocess: it is asked on every automatic step.
   */
  presence: () => WslMovePresence | Promise<WslMovePresence>
  /** `userAsked`: the user's own step may finish a committed earlier move now, reloading the window. */
  preview: (
    distro: string,
    userAsked: boolean,
    /** As for `start`. */
    initiator: WslMoveInitiator,
    /** False once the user released or snoozed the distro: its host must not be started any more. */
    stillWanted: () => boolean
  ) => Promise<WslMovePreview>
  /**
   * Runs the move. `stillWanted` turns false once the user released or snoozed the distro, or for
   * Orca's own move once Stage 2 is switched off; the port checks it after its own waits (the
   * window's panes) and refuses rather than start.
   */
  start: (
    distro: string,
    stillWanted: () => Promise<boolean>,
    /** The preview's mapped drives (refused if they map elsewhere by now) and what it showed moving. */
    fromPreview: Pick<WslMoveRequest, 'mappedDrives' | 'previewMoving'>,
    /** `user` for the user's own step (Move, Retry); any wake is `auto`. A failed `user` step holds the bridge online. */
    initiator: WslMoveInitiator,
    /** Runs once the port's own waits are over and the move is still wanted, just before it starts. */
    prepare?: () => Promise<void>
  ) => Promise<WslMoveStartResult>
  finishedMove: (distro: string) => WslMoveFinishedMove | null
  /** Reads the journal only; throws when it cannot. */
  unsettledMove: (distro: string) => WslMoveUnsettledMove | null
  /** Settles an in-doubt move and starts none; null once it is back to zero. */
  settleMove: (distro: string) => Promise<WslMoveRefusal | null>
  /** Reads the registry now; never boots the distro. Null: no move finished, only the host's saved id counts. */
  checkMovedDistro: (
    distro: string,
    move: WslMoveFinishedMove | null
  ) => Promise<WslMovedDistroVerdict>
  /** Distros with a finished move in the journal, for the startup check for a replaced distro. */
  movedDistros: () => readonly string[]
  /** Move to a replaced distro's host: drops the old moves its host doesn't hold (user act). */
  releaseForNewHost: (distro: string) => Promise<WslMoveNewHostRelease>
  /** Turns these automations back on here (a dropped move had turned them off). */
  turnOnRetakeAutomations: (ids: readonly string[]) => Promise<void>
  load: () => WslMoveOrchestratorLoad
  /** Throws on failure; never called before a load succeeded. */
  save: (
    records: ReadonlyMap<string, WslMoveOrchestratorRecord>,
    holdDistrosOnceListed?: boolean
  ) => void
  /** The distros installed now (the WSL registry); null when it cannot be read. */
  listKnownDistros: () => Promise<readonly string[] | null>
  /** Returns the cancel. */
  schedule: (delayMs: number, run: () => void) => () => void
  /** One row per state change; `cause` is the preview or result behind it. */
  track: (
    trigger: WslMoveOrchestratorTrigger,
    record: WslMoveOrchestratorRecord,
    cause?: WslMovePreview | WslMoveResult,
    event?: WslMoveOrchestratorEvent
  ) => void
  publish: (records: WslMoveOrchestratorRecord[], choicesLoaded: boolean) => void
  /** Runs a step the user asked for as their act on the distro (the WSL stopped-distro gates). */
  runAsUserAct: <T>(distro: string, act: () => Promise<T>) => Promise<T>
}
