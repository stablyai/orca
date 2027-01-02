// What a chat of the real-seam harness runs now, as its status row, journal and host's feed show it.
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import { chatPaneKey } from './external-conversation-chat'

export type SessionState = {
  items: AgentJournalRenderItem[]
  submissions: AgentJournalSubmission[]
  seq: number
  lastMessageId?: string
}

const statusRow = (
  paneKey: string,
  state: 'working' | 'done',
  at: number
): AgentStatusIpcPayload => ({
  paneKey,
  state,
  prompt: '',
  agentType: 'claude',
  connectionId: null,
  receivedAt: at,
  stateStartedAt: at,
  structuredHost: 'owned'
})

export function chatRuns(deps: {
  stateOf: (sessionId: string) => SessionState
  tick: () => number
  reply: (sessionId: string, openerId: string, text: string) => void
}) {
  // What each chat runs now, as its status row and its host's feed show it.
  const running = new Map<string, AgentJournalRenderItem>()
  // Chats whose command was sent and has no turn yet: at work already.
  const starting = new Set<string>()
  const rows = new Map<string, AgentStatusIpcPayload>()
  const paneListeners = new Set<(change: AgentPaneChange) => void>()
  const show = (id: string, state: 'working' | 'done') => {
    const paneKey = chatPaneKey(id)
    const at = deps.tick()
    rows.set(paneKey, statusRow(paneKey, state, at))
    paneListeners.forEach((tell) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the seam reads only its pane.
      tell({ kind: 'observed', paneKey } as AgentPaneChange)
    )
    return at
  }
  const journalObservers = new Set<{ sessionId: string; observer: () => void }>()
  const published = (id: string) =>
    journalObservers.forEach((each) => void (each.sessionId === id && each.observer()))
  /** The chat runs its latest message; a command's end is told by its journal alone. */
  const runLatest = (id: string) => {
    const state = deps.stateOf(id)
    const opener = state.items.findLast(
      ({ body }) => body.kind === 'message' && body.role === 'user'
    )!
    running.set(id, opener)
    starting.delete(id)
    const startedAt = show(id, 'working')
    const turnItemId = `run-${startedAt}`
    const row = (body: object): AgentJournalRenderItem => ({
      itemId: turnItemId,
      revision: 1,
      sequence: ++state.seq,
      observedAt: startedAt,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a turn row's own fields.
      body: {
        kind: 'turn',
        turnId: `prov-${turnItemId}`,
        userItemId: opener.itemId,
        startedAt,
        ...body
      } as never
    })
    state.items.push(row({ state: 'running' }))
    published(id)
    const stop = () => {
      running.delete(id)
      show(id, 'done')
    }
    return {
      again: () => show(id, 'working'),
      reply: (text: string) => {
        stop()
        state.items = state.items.filter((item) => item.itemId !== turnItemId)
        deps.reply(id, opener.itemId, text)
      },
      end: (
        outcome: 'success' | 'failure' | 'interruption',
        why?: { failure?: object; tone?: 'warning'; text?: string }
      ) => {
        stop()
        const ended = row({
          state: outcome === 'interruption' ? 'interrupted' : 'completed',
          outcome
        })
        state.items = state.items.map((item) => (item.itemId === turnItemId ? ended : item))
        if (why) {
          state.items.push({
            ...ended,
            itemId: `why-${turnItemId}`,
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a failure row's own fields.
            body: { kind: 'status', text: '', ...why } as never,
            turnScope: { kind: 'turn', turnItemId }
          })
        }
        published(id)
      }
    }
  }

  return {
    running,
    starting,
    published,
    runsCommand: (id: string) => {
      const body = running.get(id)?.body
      return body?.kind === 'message' && body.command !== undefined
    },
    runLatest,
    chat: {
      observeJournalPublications: (sessionId: string, observer: () => void) => {
        const entry = { sessionId, observer }
        journalObservers.add(entry)
        return () => journalObservers.delete(entry)
      },
      publishedWork: (id: string) => ({
        working: running.has(id),
        actionablePrompts: [],
        activeTurnOpener: running.get(id) ?? null
      })
    },
    panes: {
      readHookRow: (paneKey: string) => rows.get(paneKey) ?? null,
      onAgentPaneChange: (listener: (change: AgentPaneChange) => void) => {
        paneListeners.add(listener)
        return () => paneListeners.delete(listener)
      }
    }
  }
}
