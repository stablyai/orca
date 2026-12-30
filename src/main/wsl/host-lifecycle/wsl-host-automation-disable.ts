/**
 * Host automation writes for a released move: its copies there turn off, and the ones an older
 * build's refused undo left off turn back on.
 */
import {
  AUTOMATION_NOT_FOUND,
  openWslHostAutomationApi,
  type WslHostAutomationApi
} from './wsl-host-automation-enable'
import { errorMessage } from '#shared/errors/error-message'

/** A disable that refused partway and could not turn back on `leftOff`, which stay off. */
export class WslHostAutomationsLeftOffError extends Error {
  constructor(
    message: string,
    readonly leftOff: string[]
  ) {
    super(message)
  }
}

/**
 * Turns each off and returns them. On a refusal it turns back on the ones it had turned off,
 * then throws; any it could not turn back on ride the error as `leftOff`.
 */
export async function disableWslHostAutomations(
  userDataPath: string,
  environmentId: string,
  automationIds: readonly string[],
  signal?: AbortSignal
): Promise<string[]> {
  if (automationIds.length === 0) {
    return []
  }
  const request = await openWslHostAutomationApi(userDataPath, environmentId, signal)
  const turnedOff: string[] = []
  try {
    for (const id of automationIds) {
      const updated = await request('automation.update', { id, updates: { enabled: false } })
      if (!updated.ok) {
        // Deleted on the host since the move: nothing left to turn off.
        if (updated.error.message.includes(AUTOMATION_NOT_FOUND)) {
          continue
        }
        throw new Error(`wsl_move_automation_disable_failed:${updated.error.message}`)
      }
      turnedOff.push(id)
    }
  } catch (error) {
    // A refused undo leaves the host as it found it, as far as the host lets it.
    const leftOff = await turnOnEach(request, turnedOff)
    const message = errorMessage(error)
    throw leftOff.length > 0 ? new WslHostAutomationsLeftOffError(message, leftOff) : error
  }
  return turnedOff
}

/** Turns back on what disableWslHostAutomations turned off, when undo then refuses. */
export async function restoreWslHostAutomations(
  userDataPath: string,
  environmentId: string,
  automationIds: readonly string[],
  signal?: AbortSignal
): Promise<void> {
  if (automationIds.length === 0) {
    return
  }
  const request = await openWslHostAutomationApi(userDataPath, environmentId, signal)
  const leftOff = await turnOnEach(request, automationIds)
  if (leftOff.length > 0) {
    throw new WslHostAutomationsLeftOffError('wsl_move_automation_enable_failed', leftOff)
  }
}

/**
 * The ids it could not turn on. A refusal skips just that one; a host that stops answering ends
 * the pass, leaving the rest off, rather than hold undo's turn waiting on each.
 */
async function turnOnEach(
  request: WslHostAutomationApi,
  ids: readonly string[]
): Promise<string[]> {
  const leftOff: string[] = []
  for (const [index, id] of ids.entries()) {
    try {
      const updated = await request('automation.update', { id, updates: { enabled: true } })
      // Deleted on the host since the move: nothing left to turn back on.
      if (!updated.ok && !updated.error.message.includes(AUTOMATION_NOT_FOUND)) {
        leftOff.push(id)
      }
    } catch {
      return [...leftOff, ...ids.slice(index)]
    }
  }
  return leftOff
}
