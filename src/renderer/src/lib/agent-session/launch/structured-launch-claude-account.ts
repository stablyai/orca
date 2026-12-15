import { useSyncExternalStore } from 'react'
import type { ClaudeAccountBinding } from '../../../../../shared/agent-accounts/claude/claude-account-binding'
import type { StructuredAgentSessionLaunchIntent } from './structured-agent-session-launch-intent'

// Why in the window and not on the host: before its first message a new chat does not exist on the
// host yet, so its account rides on the create that founds it.
const pendingBySessionId = new Map<string, ClaudeAccountBinding>()
const armedByWorktreeId = new Map<string, { account: ClaudeAccountBinding; at: number }>()
// Why expire: a launch the host routed to a terminal never names a chat, so its arm must not
// reach a chat opened much later.
const ARMED_FOR_MS = 60_000
const listeners = new Set<() => void>()
const pendingChangeListeners = new Set<(sessionId: string) => void>()

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

/** Lets the launch store re-save a launch whose pending account changed. */
export function onPendingLaunchClaudeAccountChange(
  listener: (sessionId: string) => void
): () => void {
  pendingChangeListeners.add(listener)
  return () => pendingChangeListeners.delete(listener)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Only a new Claude chat on this computer names an account: ids are this host's. */
export function takesLaunchClaudeAccount(
  intent: Pick<StructuredAgentSessionLaunchIntent, 'agent' | 'target' | 'params'>
): boolean {
  return (
    intent.agent === 'claude' &&
    intent.target.kind === 'local' &&
    !intent.params.forkFrom &&
    !intent.params.resumeFrom
  )
}

/** Null returns the new chat to its project's account. */
export function setLaunchClaudeAccount(
  sessionId: string,
  account: ClaudeAccountBinding | null
): void {
  if (account) {
    pendingBySessionId.set(sessionId, account)
  } else {
    pendingBySessionId.delete(sessionId)
  }
  notify()
  for (const listener of pendingChangeListeners) {
    listener(sessionId)
  }
}

export function launchClaudeAccount(sessionId: string): ClaudeAccountBinding | undefined {
  return pendingBySessionId.get(sessionId)
}

export function useLaunchClaudeAccount(sessionId: string): ClaudeAccountBinding | undefined {
  return useSyncExternalStore(subscribe, () => pendingBySessionId.get(sessionId))
}

/** The next new chat opened in this workspace starts on `account`. */
export function armNextLaunchClaudeAccount(
  worktreeId: string,
  account: ClaudeAccountBinding
): void {
  armedByWorktreeId.set(worktreeId, { account, at: Date.now() })
}

export function disarmNextLaunchClaudeAccount(worktreeId: string): void {
  armedByWorktreeId.delete(worktreeId)
}

/** Hands an armed account to the new chat the launch just named. */
export function adoptArmedLaunchClaudeAccount(intent: StructuredAgentSessionLaunchIntent): void {
  const armed = armedByWorktreeId.get(intent.worktreeId)
  if (!armed) {
    return
  }
  armedByWorktreeId.delete(intent.worktreeId)
  if (Date.now() - armed.at < ARMED_FOR_MS && takesLaunchClaudeAccount(intent)) {
    setLaunchClaudeAccount(intent.sessionId, armed.account)
  }
}
