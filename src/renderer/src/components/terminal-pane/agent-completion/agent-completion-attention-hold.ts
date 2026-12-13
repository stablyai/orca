import { createAuthBlockQuietGate } from '../../../../../shared/agent-status/lifecycle/agent-transitions'
import type {
  AgentCompletionCoordinatorOptions,
  AgentCompletionStatusSnapshot
} from './agent-completion-coordinator-types'

const CLAUDE_PERMISSION_ATTENTION_HOLD_MS = 1_000

function sameWait(
  current: AgentCompletionStatusSnapshot | undefined,
  pending: AgentCompletionStatusSnapshot
): current is AgentCompletionStatusSnapshot {
  return (
    current?.claudePermissionWait === true &&
    current.state === 'waiting' &&
    current.stateStartedAt === pending.stateStartedAt &&
    current.toolName === pending.toolName &&
    current.toolInput === pending.toolInput
  )
}

function createClaudePermissionAttentionHold(
  readCurrent: (() => AgentCompletionStatusSnapshot | undefined) | undefined,
  deliver: (payload: AgentCompletionStatusSnapshot) => void
) {
  let pending: AgentCompletionStatusSnapshot | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  function clear(): void {
    clearTimeout(timer)
    timer = pending = undefined
  }

  function submit(payload: AgentCompletionStatusSnapshot): boolean {
    if (pending && sameWait(payload, pending)) {
      return false
    }
    clear()
    pending = payload
    timer = setTimeout(() => {
      const current = readCurrent?.()
      clear()
      if (sameWait(current, payload)) {
        deliver(current)
      }
    }, CLAUDE_PERMISSION_ATTENTION_HOLD_MS)
    return true
  }

  return { submit, clear }
}

export function createAgentCompletionAttentionHold(
  options: Pick<
    AgentCompletionCoordinatorOptions,
    'readCurrentAgentStatus' | 'subscribeCurrentAgentStatus' | 'dispatchHookLifecycle'
  >,
  deliver: (payload: AgentCompletionStatusSnapshot, publishLifecycle?: boolean) => void
) {
  const auth = createAuthBlockQuietGate({
    readCurrent: options.readCurrentAgentStatus,
    subscribe: options.subscribeCurrentAgentStatus,
    deliver
  })
  const permission = createClaudePermissionAttentionHold(
    options.readCurrentAgentStatus,
    (payload) => deliver(payload, false)
  )

  return {
    submit(payload: AgentCompletionStatusSnapshot): void {
      if (payload.claudePermissionWait) {
        auth.clear()
        if (permission.submit(payload)) {
          options.dispatchHookLifecycle?.(payload)
        }
      } else {
        permission.clear()
        auth.submit(payload)
      }
    },
    clear(): void {
      auth.clear()
      permission.clear()
    }
  }
}
