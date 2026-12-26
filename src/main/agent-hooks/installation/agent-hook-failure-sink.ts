import type { EventProps } from '../../../shared/telemetry/telemetry-event-classification'

type Failed = EventProps<'agent_hook_failed'>
type FailureSink = (
  step: Failed['step'],
  agent: Failed['agent'],
  reason: Failed['reason'],
  expectEnabled?: boolean
) => void

const ERRNO_REASONS: Readonly<Record<string, Failed['reason']>> = {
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

export const setAgentHookFailureSink = (sink: FailureSink | null): void => {
  failureSink = sink
}

function hookFailureReason(source: unknown): Failed['reason'] {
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

export function reportAgentHookFailure(
  step: Failed['step'],
  agent: Failed['agent'],
  source: unknown,
  expectEnabled?: boolean
): void {
  if (!failureSink) {
    return
  }
  try {
    failureSink(step, agent, hookFailureReason(source), expectEnabled)
  } catch {
    // Telemetry errors never affect hook setup, saving, or removal.
  }
}

export function observeRemoveStatus<T extends { state: string }>(
  agent: Failed['agent'],
  status: T,
  expectEnabled?: boolean
): T {
  if (status.state === 'error') {
    reportAgentHookFailure('remove', agent, status, expectEnabled)
  }
  return status
}
