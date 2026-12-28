// One agent session's source key, which /clear and a restart keep: a terminal agent's pane, or a chat's
// Orca session id, which the host answers with its `/clear` root.
import { botHostTarget } from '@/lib/bot-hosts'
import { resolveStructuredSessionOrcaSessionId } from '@/runtime/native-chat/orchestration/structured-session-orca-session-id'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '#shared/agent-session/identity/orca-session-address'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'

export type ActivityChatSession = { sessionId: string; hostId: ExecutionHostId }

const roots = new Map<string, string>()
const pending = new Set<string>()
const listeners = new Set<() => void>()
let version = 0

export function subscribeActivitySessionRoots(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const readActivitySessionRootsVersion = (): number => version

const ownAddress = (sessionId: string): string =>
  isOrcaSessionId(sessionId) ? formatOrcaSessionAddress(sessionId) : sessionId

export function activityChatSessionKey(sessionId: string): string {
  return `session:${roots.get(sessionId) ?? ownAddress(sessionId)}`
}

export function activitySessionKey(paneKey: string): string {
  const sessionId = chatPaneKeySessionId(paneKey)
  // A pane keeps its leaf when it moves to another tab.
  return sessionId
    ? activityChatSessionKey(sessionId)
    : `session:${parsePaneKey(paneKey)?.leafId ?? paneKey}`
}

/** Hidden keys as rows are keyed now: a chat hidden before its root arrived is saved under its own address. */
export function currentActivitySourceKeys(hidden: readonly string[]): readonly string[] {
  const current = hidden.map((key) => {
    if (!key.startsWith('session:')) {
      return key
    }
    const id = key.slice('session:'.length)
    const chat = parseOrcaSessionAddress(id)
    return chat ? activityChatSessionKey(chat) : activitySessionKey(id)
  })
  return current.some((key, index) => key !== hidden[index]) ? current : hidden
}

// A host also answers a session's own address when it does not know it yet, so that answer is not final.
const RETRY_DELAYS_MS = [1_000, 5_000]
const ASK_AGAIN_AFTER_MS = 60_000
const unrooted = new Map<string, { tries: number; at: number }>()

function askRoot({ sessionId, hostId }: ActivityChatSession, ask: string): void {
  pending.add(ask)
  void resolveStructuredSessionOrcaSessionId(botHostTarget(hostId), sessionId)
    .catch((error: unknown) => {
      console.warn('[activity] chat root read failed', error)
      return null
    })
    .then((root) => {
      if (root && root !== ownAddress(sessionId)) {
        pending.delete(ask)
        unrooted.delete(ask)
        roots.set(sessionId, root)
        version += 1
        listeners.forEach((listener) => listener())
        return
      }
      const tries = (unrooted.get(ask)?.tries ?? 0) + 1
      unrooted.set(ask, { tries, at: Date.now() })
      const delay = RETRY_DELAYS_MS[tries - 1]
      if (delay === undefined) {
        pending.delete(ask)
      } else {
        setTimeout(() => askRoot({ sessionId, hostId }, ask), delay)
      }
    })
}

/** Asks each chat's host for its root; only an answer naming another session is kept for good. */
export function requestActivitySessionRoots(chats: readonly ActivityChatSession[]): void {
  for (const chat of chats) {
    const ask = `${chat.hostId}\0${chat.sessionId}`
    const last = unrooted.get(ask)
    if (
      roots.has(chat.sessionId) ||
      pending.has(ask) ||
      !isOrcaSessionId(chat.sessionId) ||
      (last && Date.now() - last.at < ASK_AGAIN_AFTER_MS)
    ) {
      continue
    }
    askRoot(chat, ask)
  }
}
