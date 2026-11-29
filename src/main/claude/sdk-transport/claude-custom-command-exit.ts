// A custom Command in Settings → Agents that ran and stopped before Claude started: the start's
// failure names it only on full evidence, so a missing folder, a signal or a host fault keeps its
// own words and fix instead of advice to reset a valid setting.
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import {
  providerExitStatusText,
  withLostProviderOutcome
} from '../../provider-process/provider-process-exit-status'
import type { ProviderChild } from '../../provider-process/provider-child'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { AgentSessionAcquisitionRefusal } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  startupAcquisitionRefusal,
  withObservedProviderExit
} from '../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { claudeStreamJsonExitError } from './claude-stream-json-exit-error'
import { withProviderSpawnAbsence } from '../../provider-process/provider-executable-missing'
import { finished } from 'node:stream/promises'

/** Bound the wait for the pipes to drain after the root exit; stderr written last is the reason. */
export const CUSTOM_COMMAND_DRAIN_MS = 2_000

type Evidence = Pick<
  ManagedProviderProcess,
  'spawnAbsence' | 'processless' | 'exitStatus' | 'rootExitObserved' | 'stderrTail'
>

/** The refusal when this launch's custom Command is proven to have run and exited on its own,
 *  without stdout, once its pipes drained; undefined on any weaker evidence. */
export function customCommandExitRefusal(
  command: string | undefined,
  managed: Evidence,
  child: Pick<ProviderChild, 'pid' | 'outcomeLost'>,
  evidence: { heard: boolean; drained: boolean },
  cause?: Error
): AgentSessionAcquisitionRefusal | undefined {
  const status = managed.exitStatus
  if (
    !command ||
    child.pid === undefined ||
    child.outcomeLost ||
    managed.spawnAbsence !== null ||
    managed.processless ||
    !managed.rootExitObserved ||
    !status ||
    status.signal !== null ||
    status.code === null ||
    !evidence.drained ||
    evidence.heard
  ) {
    return undefined
  }
  const reported = startupAcquisitionRefusal(
    claudeStreamJsonExitError(managed.stderrTail(), status, cause)
  )
  if (reported) {
    return reported
  }
  const how = providerExitStatusText(status)
  const stderr = managed.stderrTail().trim()
  const message = `custom claude Command exited before starting ${how}${stderr ? `: ${stderr}` : ''}`
  const refusal = AgentSessionAcquisitionRefusal.agentCommandExited(message, command)
  return withProviderDiagnostic(
    Object.assign(refusal, cause ? { cause } : {}),
    providerDiagnostic([how, stderr].filter(Boolean).join('\n'), 'log')
  )
}

/** `refusalOnly`: answer only with a refusal, at once when the child has already written output. */
export type CustomCommandExitVerdict = (
  cause?: Error,
  options?: { refusalOnly?: boolean }
) => Promise<Error | undefined>

/** Watches one launch's pipes; `verdict` waits briefly for them to drain, then judges. */
export function observeCustomCommandExit(
  command: string | undefined,
  managed: Evidence,
  child: Pick<ProviderChild, 'pid' | 'outcomeLost' | 'once' | 'stdout' | 'stderr'>,
  heard: () => boolean
): CustomCommandExitVerdict {
  const drained = Promise.withResolvers<true>()
  if (command) {
    child.once('close', () => drained.resolve(true))
  }
  const outputSettled: Promise<{ closed: boolean; drained: boolean } | undefined> = command
    ? Promise.all([
        drained.promise,
        finished(child.stdout, { cleanup: true }).then(
          () => true,
          () => false
        ),
        finished(child.stderr, { cleanup: true }).then(
          () => true,
          () => false
        )
      ]).then(([closed, stdout, stderr]) => ({ closed, drained: stdout && stderr }))
    : Promise.resolve(undefined)
  return async (cause, options) => {
    if (!command || (options?.refusalOnly && heard())) {
      return undefined
    }
    const output = await withTimeout(outputSettled, CUSTOM_COMMAND_DRAIN_MS, undefined)
    if (!output?.closed || !managed.rootExitObserved) {
      return undefined
    }
    const settled = withObservedProviderExit(
      withProviderSpawnAbsence(
        claudeStreamJsonExitError(managed.stderrTail(), managed.exitStatus, cause),
        managed.spawnAbsence
      )
    )
    withLostProviderOutcome(settled, child)
    const refusal = customCommandExitRefusal(
      command,
      managed,
      child,
      { heard: heard(), drained: output.drained },
      cause
    )
    return options?.refusalOnly ? refusal : (refusal ?? settled)
  }
}
