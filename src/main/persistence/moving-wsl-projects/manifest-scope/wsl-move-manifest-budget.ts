/**
 * A WSL move's manifest must fit one catalog request with room to spare: every stage, state and
 * abort carries it whole, and a reset that cannot carry it can only ask the host by identity.
 * Capping it when the move is recorded keeps new moves out of that gap entirely.
 */
import type {
  OrcadMigrationCatalogPayload,
  OrcadMigrationDormantStatePayload,
  OrcadMigrationManifest
} from '#shared/orcad-migration/orcad-migration-manifest'
import { isPaneSleepRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { WslMoveManifestPart } from '#shared/wsl-move/wsl-move-driver-types'
import { ORCAD_MIGRATION_MANIFEST_TOO_LARGE } from '../../../managed-server/migration/catalog/orcad-migration-payload-capacity'
import { ORCAD_MIGRATION_REQUEST_PARAMS_BUDGET_BYTES } from '../../../managed-server/migration/catalog/orcad-migration-request-budget'
import { formatFileSize } from '#shared/text/format-bytes'

// Headroom for a host whose request limit is a little lower than this build's.
const WSL_MOVE_MANIFEST_MARGIN_BYTES = 16 * 1024

export const WSL_MOVE_MANIFEST_REQUEST_BUDGET_BYTES =
  ORCAD_MIGRATION_REQUEST_PARAMS_BUDGET_BYTES - WSL_MOVE_MANIFEST_MARGIN_BYTES

// The pause saves the last prompt (up to 200 characters) and sleep fields on each agent's record.
const PAUSE_GROWTH_PER_AGENT_BYTES = 1024
// A few agents that have no record yet, and the window's own last save.
const PAUSE_GROWTH_BASE_BYTES = 8 * 1024

/** Too much saved state for one move; the message starts with the refusal's code. */
export class WslMoveManifestTooLargeError extends Error {
  constructor(
    readonly userMessage: string,
    readonly largestPart: WslMoveManifestPart
  ) {
    super(`wsl_move_manifest_too_large:${userMessage}`)
    this.name = 'WslMoveManifestTooLargeError'
  }
}

export function wslMoveManifestRequestBytes(manifest: OrcadMigrationManifest): number {
  return Buffer.byteLength(JSON.stringify({ manifest }), 'utf8')
}

/** What the pause can add to a manifest exported before it. */
export function wslMovePauseGrowthBytes(manifest: OrcadMigrationManifest): number {
  const records =
    manifest.payload.dormantState?.workspaceSession?.sleepingAgentSessionsByPaneKey ?? {}
  const awake = Object.values(records).filter((record) => !isPaneSleepRecord(record)).length
  return PAUSE_GROWTH_BASE_BYTES + awake * PAUSE_GROWTH_PER_AGENT_BYTES
}

/** Throws the user-facing refusal before a move is recorded, so nothing is fenced. */
export function assertWslMoveManifestFits(manifest: OrcadMigrationManifest, reserve = 0): void {
  const bytes = wslMoveManifestRequestBytes(manifest) + reserve
  if (bytes > WSL_MOVE_MANIFEST_REQUEST_BUDGET_BYTES) {
    throw manifestTooLarge(manifest.payload, bytes)
  }
}

/** The parser's own cap is a little higher and says only its code. */
export function parsedWithinWslMoveLimit<T>(
  parse: () => T,
  payload: OrcadMigrationCatalogPayload
): T {
  try {
    return parse()
  } catch (error) {
    if (error instanceof Error && error.message === ORCAD_MIGRATION_MANIFEST_TOO_LARGE) {
      throw manifestTooLarge(payload, jsonBytes(payload))
    }
    throw error
  }
}

export function wslMoveRunHistoryTooLarge(bytes: number, maxBytes: number): Error {
  return new WslMoveManifestTooLargeError(
    `The automation run history of these projects is too large to move in one step ` +
      `(${formatFileSize(bytes, 'up')}, limit ${formatFileSize(maxBytes, 'down')}). ${NEXT_STEP.run_history}`,
    'run_history'
  )
}

const NEXT_STEP: Record<WslMoveManifestPart, string> = {
  run_history:
    'Move fewer projects at a time, or delete automations you no longer need: their run history goes with them.',
  workspace_details:
    'Most of it is workspace details, such as notes and review comments. Move fewer projects at a time, or delete workspaces you no longer need first.',
  tabs: 'Move fewer projects at a time, or close unused tabs and clear old terminal history first.',
  other: 'Move fewer projects at a time.'
}

function manifestTooLarge(
  payload: OrcadMigrationCatalogPayload,
  bytes: number
): WslMoveManifestTooLargeError {
  const projects = payload.repositories.length + payload.folderWorkspaces.length
  const part = largestPart(payload)
  return new WslMoveManifestTooLargeError(
    `The saved state of ${projects === 1 ? 'this project' : `these ${projects} projects`} ` +
      `is too large to move in one step (${formatFileSize(bytes, 'up')}, limit ${formatFileSize(WSL_MOVE_MANIFEST_REQUEST_BUDGET_BYTES, 'down')}). ` +
      `${part === 'run_history' ? 'Most of it is automation run history. ' : ''}${NEXT_STEP[part]}`,
    part
  )
}

function largestPart(payload: OrcadMigrationCatalogPayload): WslMoveManifestPart {
  const {
    automationRuns,
    worktreeMeta,
    worktreeLineage,
    workspaceLineage,
    workspaceSession,
    terminalScrollbackSnapshots,
    ...rest
  }: Partial<OrcadMigrationDormantStatePayload> = payload.dormantState ?? {}
  const parts: [WslMoveManifestPart, unknown][] = [
    ['run_history', automationRuns],
    [
      'workspace_details',
      [worktreeMeta, worktreeLineage, workspaceLineage, payload.folderWorkspaces]
    ],
    ['tabs', [workspaceSession, terminalScrollbackSnapshots]],
    ['other', [rest, payload.repositories, payload.projectGroups]]
  ]
  return parts
    .map(([part, value]) => ({ part, bytes: jsonBytes(value) }))
    .reduce((largest, next) => (next.bytes > largest.bytes ? next : largest)).part
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value ?? null), 'utf8')
}
