import {
  isAgentHookInstallFailure,
  type AgentHookWriteTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { hasAgentHooksOnDisk } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { errorStatus } from './managed-agent-hook-status-report'

type Step = 'save' | 'setup' | 'remove'
type Agent = AgentHookWriteTarget | 'none'
type Reason =
  | 'permission'
  | 'disk_full'
  | 'not_found'
  | 'invalid_file'
  | 'changed_meanwhile'
  | 'timeout'
  | 'unknown'
type Outcome =
  | Exclude<AgentHookInstallStatus['state'], 'skipped'>
  | NonNullable<AgentHookInstallStatus['skipReason']>
  | 'unknown'
type FailureSink = (step: Step, agent: Agent, reason: Reason) => void

const ERRNO_REASONS: Readonly<Record<string, Reason>> = {
  EACCES: 'permission',
  EPERM: 'permission',
  EROFS: 'permission',
  ENOSPC: 'disk_full',
  EDQUOT: 'disk_full',
  ENOENT: 'not_found',
  ENOTDIR: 'not_found',
  ETIMEDOUT: 'timeout',
  SSH_MUX_REQUEST_TIMEOUT: 'timeout'
}

// Empty until the desktop telemetry session binds it, so CLI loads stay silent.
let failureSink: FailureSink | null = null
let codexSetupOutcome: Outcome | undefined

export function setAgentHookFailureSink(sink: FailureSink | null): void {
  failureSink = sink
  codexSetupOutcome = undefined
}

export const readCodexHookSetupOutcome = (): Outcome | undefined => codexSetupOutcome

export const hookSetupFromStatus = (
  status: Pick<AgentHookInstallStatus, 'state' | 'skipReason'> | undefined
): Outcome =>
  !status ? 'unknown' : status.state === 'skipped' ? (status.skipReason ?? 'unknown') : status.state

export function hookFailureReason(source: unknown): Reason {
  if (typeof source !== 'object' || source === null) {
    return 'unknown'
  }
  const code = 'errorCode' in source ? source.errorCode : 'code' in source ? source.code : undefined
  if (typeof code === 'string' && Object.hasOwn(ERRNO_REASONS, code)) {
    return ERRNO_REASONS[code]
  }
  const kind = 'failureKind' in source ? source.failureKind : undefined
  return kind === 'parse' ? 'invalid_file' : kind === 'race' ? 'changed_meanwhile' : 'unknown'
}

export function reportAgentHookFailure(step: Step, agent: Agent, source: unknown): void {
  if (!failureSink) {
    return
  }
  try {
    failureSink(step, agent, hookFailureReason(source))
  } catch {
    // Telemetry errors never affect hook setup, saving, or removal.
  }
}

export function reportCodexHookOutcome(
  result: AgentHookInstallStatus | 'installed' | 'cli_not_found' | 'version' | undefined
): void {
  if (!failureSink) {
    return
  }
  if (result === undefined || typeof result === 'string') {
    codexSetupOutcome = result === 'version' ? 'not_installed' : result
    if (result === 'version') {
      reportAgentHookFailure('setup', 'codex', undefined)
    }
    return
  }
  codexSetupOutcome = hookSetupFromStatus(result)
  if (isAgentHookInstallFailure(result)) {
    reportAgentHookFailure('setup', 'codex', result)
  }
}

export async function runHookRemovers<T>(
  entries: readonly (readonly [
    AgentHookWriteTarget,
    (options?: T) => AgentHookInstallStatus | Promise<AgentHookInstallStatus>
  ])[],
  allowed: ReadonlySet<string> | null,
  options?: T,
  parallel = false
): Promise<AgentHookInstallStatus[]> {
  const selected = allowed ? entries.filter(([agent]) => allowed.has(agent)) : entries
  const run = async ([agent, remove]: (typeof entries)[number]) => {
    if (agent === 'codex') {
      reportCodexHookOutcome(undefined)
    }
    try {
      const status = await remove(options)
      if (status.state === 'error' || hasAgentHooksOnDisk(status)) {
        reportAgentHookFailure('remove', agent, status)
      }
      return status
    } catch (error) {
      reportAgentHookFailure('remove', agent, error)
      return errorStatus(agent, error)
    }
  }
  if (parallel) {
    return await Promise.all(selected.map(run))
  }
  const results: AgentHookInstallStatus[] = []
  for (const entry of selected) {
    results.push(await run(entry))
  }
  return results
}
