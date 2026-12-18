import type { ActiveTerminalNoteTarget } from './active-agent-note-target'
import type {
  ActiveAgentNotesSendFailureCode,
  ActiveAgentNotesSendResult
} from './active-agent-note-send-result'
import { hasRuntimeRpcErrorCode } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'

const TERMINAL_RUNTIME_FAILURE_CODES = [
  'terminal_handle_stale',
  'terminal_exited',
  'terminal_gone',
  'no_active_terminal'
] as const

export function reportNoteSendFailure(
  result: ActiveAgentNotesSendResult,
  noteTarget: ActiveTerminalNoteTarget | null
): ActiveAgentNotesSendResult {
  if (result.status === 'sent' || result.status === 'empty') {
    return result
  }
  const code = result.code ?? codeForStatus(result.status)
  console.warn('[review-notes] send failed', {
    code,
    status: result.status,
    tabId: noteTarget?.tabId,
    leafId: noteTarget?.leafId
  })
  return { ...result, code }
}

export type RuntimeNoteSendFailure =
  | { status: 'no-active-terminal'; code: (typeof TERMINAL_RUNTIME_FAILURE_CODES)[number] }
  | { status: 'not-writable'; code: 'terminal_not_writable' }
  | { status: 'status-unavailable'; code: 'runtime-timeout' | 'runtime-unverifiable' }

export function runtimeNoteSendFailure(error: unknown): RuntimeNoteSendFailure {
  const code = TERMINAL_RUNTIME_FAILURE_CODES.find((token) => hasRuntimeRpcErrorCode(error, token))
  if (code) {
    return { status: 'no-active-terminal', code }
  }
  if (hasRuntimeRpcErrorCode(error, 'terminal_not_writable')) {
    return { status: 'not-writable', code: 'terminal_not_writable' }
  }
  return {
    status: 'status-unavailable',
    code: isTimeoutError(error) ? 'runtime-timeout' : 'runtime-unverifiable'
  }
}

function isTimeoutError(error: unknown): boolean {
  if (hasRuntimeRpcErrorCode(error, 'runtime_timeout')) {
    return true
  }
  const message = error instanceof Error ? error.message : String(error)
  return message.includes('timeout')
}

function codeForStatus(
  status: Exclude<ActiveAgentNotesSendResult['status'], 'sent' | 'empty'>
): ActiveAgentNotesSendFailureCode {
  switch (status) {
    case 'no-active-terminal':
      return 'no-inventory-match'
    case 'no-agent':
      return 'no-agent'
    case 'permission':
      return 'agent-permission'
    case 'approval-unseen':
      return 'terminal-send-approval-unseen'
    case 'host-update-required':
      return 'host-send-approval-guard-missing'
    case 'status-unavailable':
      return 'status-unavailable'
    case 'not-ready':
      return 'terminal_wait_timeout'
    case 'not-writable':
      return 'terminal-send-refused'
    case 'partial-submit-failed':
      return 'submit-send-error'
    case 'unconfirmed':
      return 'runtime-unverifiable'
  }
}
