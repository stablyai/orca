/**
 * What an older build's undo left behind: host automation copies it turned off and recorded on the
 * move, settled at startup and retried, and the local automation writes a re-take still uses.
 */
import type { Automation } from '../../../../shared/automations/automation-definition'
import type { WslMoveCutover } from '../../../../shared/wsl-move/wsl-move-cutover'
import { listWslMoveCutovers, writeWslMoveCutover } from './wsl-move-cutover-journal'
import { runWslMoveHostAutomationsTurn } from './wsl-move-host-automations-lock'

export type WslMoveLocalAutomationStateUpdate = { id: string; enabled: boolean }

export type WslMoveLocalAutomationWriteResult = {
  applied: WslMoveLocalAutomationStateUpdate[]
  error?: unknown
}

export type WslMoveHostAutomationPorts = {
  listHere: () => readonly Pick<Automation, 'id' | 'enabled'>[]
  setHere: (
    updates: readonly WslMoveLocalAutomationStateUpdate[]
  ) => WslMoveLocalAutomationWriteResult
  /** Copies turned back on: each schedule's next run moves past now, as a disabled one is never advanced. */
  advanceHere: (automationIds: readonly string[]) => void
  /** Makes the local automation writes durable before the cutover record is dropped. */
  flushHere: () => Promise<void>
}

/** The copies here whose `enabled` differs from the user's choice. */
function wslMoveLocalAutomationStateUpdates(
  localAutomations: readonly Pick<Automation, 'id' | 'enabled'>[],
  intent: Readonly<Record<string, boolean>>
): { id: string; enabled: boolean }[] {
  return localAutomations.flatMap((automation) => {
    const enabled = intent[automation.id]
    return enabled === undefined || enabled === automation.enabled
      ? []
      : [{ id: automation.id, enabled }]
  })
}

function leftOffOf(error: unknown): string[] {
  return typeof error === 'object' &&
    error !== null &&
    'leftOff' in error &&
    Array.isArray(error.leftOff)
    ? error.leftOff.filter((id): id is string => typeof id === 'string')
    : []
}

/** Gives the copies here `intent` and flushes them to disk; resolves to how to undo that write. */
export async function applyWslMoveAutomationStatesHere(
  ports: WslMoveHostAutomationPorts,
  intent: Readonly<Record<string, boolean>>
): Promise<() => Promise<void>> {
  const updates = wslMoveLocalAutomationStateUpdates(ports.listHere(), intent)
  if (updates.length === 0) {
    return async () => {}
  }
  const { applied, error } = ports.setHere(updates)
  const revert = async () => {
    if (applied.length === 0) {
      return
    }
    try {
      ports.setHere(applied.map(({ id, enabled }) => ({ id, enabled: !enabled })))
      await ports.flushHere()
    } catch (revertError) {
      console.warn('[wsl-move] Could not put an automation here back:', revertError)
    }
  }
  if (error !== undefined) {
    await revert()
    throw error
  }
  try {
    const enabledIds = applied.filter((update) => update.enabled).map((update) => update.id)
    if (enabledIds.length > 0) {
      ports.advanceHere(enabledIds)
    }
    await ports.flushHere()
  } catch (applyError) {
    await revert()
    throw applyError
  }
  return revert
}

function readMove(userDataPath: string, migrationId: string): WslMoveCutover | undefined {
  return listWslMoveCutovers(userDataPath).find((entry) => entry.migrationId === migrationId)
}

function withUndoAutomationFields(
  cutover: WslMoveCutover,
  intent: Record<string, boolean>,
  leftOff: string[]
): WslMoveCutover {
  const { undoHostAutomationIntent: _intent, hostAutomationsLeftOff: _leftOff, ...rest } = cutover
  return {
    ...rest,
    ...(Object.keys(intent).length > 0 ? { undoHostAutomationIntent: intent } : {}),
    ...(leftOff.length > 0 ? { hostAutomationsLeftOff: leftOff } : {})
  }
}

/**
 * At startup no undo is running, so a recorded choice is an undo a crash interrupted: what it
 * read as on goes back on through the retry and keeps its choice for a later undo; the rest clears.
 */
export function settleInterruptedWslMoveUndos(userDataPath: string): void {
  for (const cutover of listWslMoveCutovers(userDataPath)) {
    const intent = cutover.undoHostAutomationIntent
    if (!intent) {
      continue
    }
    const on = Object.entries(intent).flatMap(([id, enabled]) => (enabled ? [id] : []))
    const left = [...new Set([...(cutover.hostAutomationsLeftOff ?? []), ...on])].sort()
    const kept = Object.fromEntries(on.map((id) => [id, true]))
    writeWslMoveCutover(userDataPath, withUndoAutomationFields(cutover, kept, left))
  }
}

export type WslMoveHostAutomationRetryHost = {
  restore: (
    environmentId: string,
    automationIds: readonly string[],
    signal?: AbortSignal
  ) => Promise<void>
  disable: (
    environmentId: string,
    automationIds: readonly string[],
    signal?: AbortSignal
  ) => Promise<unknown>
}

/** Turns back on what refused undos left off; true while any is still left off. */
export async function retryWslMoveHostAutomationsLeftOff(
  userDataPath: string,
  host: WslMoveHostAutomationRetryHost,
  /** Only this host's moves; every host's when absent. */
  environmentId?: string
): Promise<boolean> {
  let remaining = false
  for (const { migrationId, destinationEnvironmentId } of listWslMoveCutovers(userDataPath)) {
    if (environmentId !== undefined && destinationEnvironmentId !== environmentId) {
      continue
    }
    const left = await runWslMoveHostAutomationsTurn(async (signal) => {
      // Fresh inside the turn: an undo may have released the move, or a pass advanced it.
      const cutover = readMove(userDataPath, migrationId)
      const ids = cutover?.hostAutomationsLeftOff ?? []
      if (!cutover || ids.length === 0) {
        return 0
      }
      let stillOff: string[] = []
      try {
        // Unraced: restore ends each request at the deadline and its error names what stayed off.
        await host.restore(cutover.destinationEnvironmentId, ids, signal)
      } catch (error) {
        stillOff = leftOffOf(error).length > 0 ? leftOffOf(error) : ids
      }
      const turnedOn = new Set(ids.filter((id) => !stillOff.includes(id)))
      const current = readMove(userDataPath, migrationId)
      if (!current) {
        // Released meanwhile: the project is local again, so what this turned on goes back off.
        await host
          .disable(cutover.destinationEnvironmentId, [...turnedOn], signal)
          .catch((error) => {
            console.warn("[wsl-move] Could not turn a released move's host automations off:", error)
          })
        return 0
      }
      const leftOff = (current.hostAutomationsLeftOff ?? []).filter((id) => !turnedOn.has(id))
      const intent = Object.fromEntries(
        Object.entries(current.undoHostAutomationIntent ?? {}).filter(([id]) => !turnedOn.has(id))
      )
      writeWslMoveCutover(userDataPath, withUndoAutomationFields(current, intent, leftOff))
      return leftOff.length
    })
    remaining ||= left > 0
  }
  return remaining
}
