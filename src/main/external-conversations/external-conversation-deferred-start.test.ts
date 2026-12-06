import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import { chatPaneKey } from './external-conversation-chat'
import { ChatTurns } from './external-conversation-chat-turns'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import type { ConversationEvent } from './external-conversation-events'

// U1: a delivery's pending send on an idle chat shows the row working before any provider turn
// exists. Its start is told only once one does, so a send the pause refused first never gets a start
// it would never end; a real send's start is told, with the same date, when its turn appears.
const sessionId = 'chat-1'
const paneKey = chatPaneKey(sessionId)
const link: ExternalConversationLink = {
  source: 'slack',
  externalId: 'T0TEAM:C0CHANNEL:1.0:U0BOT',
  sessionId,
  agent: 'antigravity',
  paneKey,
  createdAt: 0
}
const SENT = 1_000
// The delivery's own send (its journal key), and the turns a provider runs.
const SEND_A = 'orca-send-a'
const OTHER_B = 'orca-send-b'

function idleChat() {
  const events: ConversationEvent[] = []
  let row: AgentStatusIpcPayload | null = null
  let providerTurn: number | null = null
  let opener: string | null = null
  let latestTurn: string | null = null
  const waiting: string[] = [SEND_A]
  const chats = new ChatTurns({
    setTimer: () => ({ cancel: () => {} }),
    now: () => SENT + 50_000,
    workerActivities: async () => null,
    linkedFor: () => ({ link, workspace: { worktreeId: 'wt', sshHostId: null } }),
    emit: (event) => events.push(event),
    readHookRow: () => row,
    pendingPrompt: () => null,
    chatTurnOrigin: () => 'delivery',
    chatTurnDelivered: () => true,
    // As ChatDeliveries.started: the turn that names the delivery takes its waiting send.
    chatTurnDelivery: () => {
      waiting.splice(0)
      return 'd1'
    },
    chatTurnSends: () => waiting,
    runningTurnReported: () => false,
    workLinks: async () => [],
    promptsAudience: () => true,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DeferredStarts reads only the opener's id.
    turnOpener: () => (opener ? ({ itemId: opener } as AgentJournalRenderItem) : null),
    latestTurnId: () => latestTurn,
    keepAdoptedTurn: () => {},
    turnStartedAt: () => providerTurn
  })
  const show = (state: 'working' | 'done', at: number) => {
    row = {
      paneKey,
      state,
      prompt: '',
      connectionId: null,
      receivedAt: at,
      stateStartedAt: at,
      structuredHost: 'owned'
    }
    chats.observe(paneKey)
  }
  const end = (outcome: AgentJournalTurnOutcome, paused = false, requestId?: string) =>
    chats.news({
      kind: 'turn-ended',
      sessionId,
      outcome,
      ...(requestId ? { requestId } : {}),
      ...(paused ? { pausedBeforeAgent: true as const } : {}),
      readTurn: () => new Promise<EndedChatTurn>(() => {}),
      at: SENT + 10_000
    })
  const starts = () => events.filter((event) => event.kind === 'turn-started')
  return {
    show,
    end,
    starts,
    events,
    /** A provider turn starts, opened by `by` (the delivery's own send unless named). */
    turnRuns: (at: number, by = SEND_A) => {
      providerTurn = at
      opener = by
    },
    /** The chat's newest turn before the delivery's send (a turn that finished). */
    finished: (turnId: string) => {
      latestTurn = turnId
    }
  }
}

it('never tells a start for a pending send the pause refused before any turn ran', () => {
  const chat = idleChat()
  chat.show('working', SENT)
  expect(chat.starts()).toEqual([])
  chat.show('done', SENT + 5_000)
  chat.end('failure', true)
  expect(chat.events).toEqual([])
})

it('tells a real send’s start, with its date, once its provider turn runs', () => {
  const chat = idleChat()
  chat.show('working', SENT)
  expect(chat.starts()).toEqual([])
  chat.turnRuns(SENT + 300)
  chat.show('working', SENT + 300)
  expect(chat.starts()).toEqual([expect.objectContaining({ at: SENT, deliveryId: 'd1' })])
})

it('tells a held start before its end when no turn showed meanwhile', () => {
  const chat = idleChat()
  chat.show('working', SENT)
  chat.show('done', SENT + 5_000)
  expect(chat.starts()).toEqual([])
  // Its end is told after its turn is read; its start goes out at the end, first.
  chat.end('success')
  expect(chat.starts()).toEqual([expect.objectContaining({ at: SENT, deliveryId: 'd1' })])
})

it('never tells a held start for a later turn, nor at the paused end that follows it', () => {
  const chat = idleChat()
  chat.show('working', SENT)
  chat.show('done', SENT + 5_000)
  // A person's next turn runs before the paused send's end is read.
  chat.turnRuns(SENT + 20_000)
  chat.show('working', SENT + 20_000)
  chat.end('failure', true)
  expect(chat.starts()).toEqual([expect.objectContaining({ at: SENT + 20_000 })])
})

it('never tells an earlier send’s held start for a later provider turn, with no done between (U1b)', () => {
  const chat = idleChat()
  chat.show('working', SENT)
  // Another send's turn runs while the row stays working: no done is observed in between.
  chat.turnRuns(SENT + 20_000, OTHER_B)
  chat.show('working', SENT + 20_000)
  chat.end('failure', true)
  expect(chat.starts().map((start) => start.kind === 'turn-started' && start.at)).not.toContain(
    SENT
  )
})

it('keeps a held start through the late end of the turn before it, then the pause drops it (S1a)', () => {
  const chat = idleChat()
  chat.finished('turn-r')
  chat.show('working', SENT)
  // R's end, held back behind the pending send, arrives once the pause refuses that send.
  chat.end('success', false, 'turn-r')
  expect(chat.starts()).toEqual([])
  chat.end('failure', true)
  expect(chat.starts()).toEqual([])
})
