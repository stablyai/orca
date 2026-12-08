/** What the move orchestrator (D3a) reads and drives, so tests and production share one shape. */
import type {
  WslMovePreview,
  WslMoveRequest,
  WslMoveResult
} from '../../../../shared/wsl-move/wsl-move-driver-types'
import type { WslMoveUseLocallyResult } from '../../../../shared/wsl-move/wsl-moved-project'
import type { WslMoveInitiator } from '../../../../shared/wsl-move/wsl-move-cutover'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorTrigger
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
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

export type WslMoveHostReadiness = 'ready' | 'not-running' | 'unverifiable' | 'failed'

/** The newest finished move of a distro, as R38's check needs it. */
export type WslMoveFinishedMove = { migrationId: string; distroGuid?: string }

export type WslMoveOrchestratorPorts = {
  now: () => number
  appVersion: string
  /** Kill switches for automatic starts (env, rollout); explicit user actions still run. */
  autoMoveEnabled: () => boolean
  /** Stage 2: wakes may start a move of the user's bridge projects. Stage 1: only their own act. */
  autoMovesBridgeProjects: () => boolean
  /**
   * Readies the distro's host for an automatic step, only if the distro is confirmed running:
   * connects or adds its host then, and never boots it (A1). A failed running-distro read is
   * `unverifiable`, never `not-running`: losing contact is no evidence either way.
   */
  prepareHost: (distro: string, stillWanted: () => boolean) => Promise<WslMoveHostReadiness>
  /** E11: the user's Remove of the distro's host has not proven its server stopped. */
  hostRemovalPending: (distro: string) => boolean | Promise<boolean>
  /** Whether the distro has a WSL host record or bridge projects; a distro with neither is pruned. */
  isDistroInUse: (distro: string, check?: WslMoveInUseCheck) => boolean | Promise<boolean>
  /** Whether the distro still has a WSL host record; never connects. */
  hasHost: (distro: string) => boolean | Promise<boolean>
  /** Whether the distro's host connection is ready now; never connects. Gates timer steps. */
  isHostReady: (distro: string) => boolean
  /** `userAsked`: the user's own step may finish a committed earlier move now, reloading the window. */
  preview: (distro: string, userAsked: boolean) => Promise<WslMovePreview>
  /**
   * Runs the move. `stillWanted` turns false once the user released or snoozed the distro; the
   * port checks it after its own waits (the window's panes) and refuses rather than start.
   */
  start: (
    distro: string,
    stillWanted: () => boolean,
    /** The preview's mapped drives (refused if they map elsewhere by now) and what it showed moving. */
    fromPreview: Pick<WslMoveRequest, 'mappedDrives' | 'previewMoving'>,
    /** `user` for the user's own step (Move, Retry); any wake is `auto`. Telemetry only. */
    initiator: WslMoveInitiator
  ) => Promise<WslMoveResult>
  finishedMove: (distro: string) => WslMoveFinishedMove | null
  /** R38: reads the registry and, when ready, the host's catalog; never boots the distro. */
  checkMovedDistro: (distro: string, move: WslMoveFinishedMove) => Promise<WslMovedDistroVerdict>
  /**
   * R38 restore, step one: drop every finished move of the distro, newest first, so its retained
   * rows can move again. The window reloads after a release; the move waits for the next trigger.
   */
  releaseFinishedMove: (
    distro: string,
    unsavedWorkspaceIds: readonly string[]
  ) => Promise<WslMoveUseLocallyResult>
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
    cause?: WslMovePreview | WslMoveResult
  ) => void
  publish: (records: WslMoveOrchestratorRecord[], choicesLoaded: boolean) => void
  /** Runs a step the user asked for as their act on the distro (the WSL stopped-distro gates). */
  runAsUserAct: <T>(distro: string, act: () => Promise<T>) => Promise<T>
}
