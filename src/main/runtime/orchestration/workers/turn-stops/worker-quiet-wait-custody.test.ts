import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { AGENT_DONE_QUIET_MS } from '../../../../../shared/agent-status/lifecycle/agent-transitions'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import type { StructuredAgentSessionRestartCut } from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-resume-contract'
import { SELF_WAKE_FALLBACK_MS } from './chat-worker-background-wake'
import type { RestartWorkerStopReportDeps } from './restart-worker-stop-report'
import type { TerminalWorkerTurnStops } from './terminal-worker-turn-stops'
import { observeChatWorkerWorking } from './chat-worker-turn-stops'
import { QUIET_WAIT_NOTICE_AFTER_MS, QUIET_WAIT_REPORT_COVERS_MS } from './worker-quiet-wait-notice'
import { RESTORED_OUTPUT_OMITTED } from './stored-rest-words'
import {
  MINUTE,
  QUIET_SUBJECT,
  QuietWaitHost,
  TURN_END,
  TURN_START,
  heldRow
} from './worker-quiet-wait.test-fixture'

const SESSION = '22222222-2222-4222-8222-222222222222'
const CHAT_PANE = chatPaneKey(SESSION)

/** A chat worker whose turn ended at `TURN_END` while its own background task runs. Chats carry no
 *  host-stamped turn opening. */
function chatHeld(agentType: string, extra: Partial<AgentStatusIpcPayload> = {}) {
  const { turnStartedAt, ...row } = heldRow(TURN_END, {
    paneKey: CHAT_PANE,
    tabId: structuredAgentSessionTabId(SESSION),
    structuredHost: 'owned',
    agentType,
    backgroundCommands: ['sleep 1800 && tail -n 50 soak.log'],
    lastAssistantMessage: 'Soak launched in the background; I will check the log when it ends.',
    ...extra
  })
  void turnStartedAt
  return row
}

const chatIdle = (agentType: string) =>
  chatHeld(agentType, { state: 'done', workingMode: undefined, backgroundCommands: undefined })

const chatLead = (agentType: string, at: number) =>
  chatHeld(agentType, {
    workingMode: undefined,
    backgroundCommands: undefined,
    lastAssistantMessage: undefined,
    mainAgent: { state: 'working', stateStartedAt: at }
  })

function session(): OrcaSessionId {
  if (!isOrcaSessionId(SESSION)) {
    throw new Error('test session id must be an Orca session id')
  }
  return SESSION
}

/** The chat worker's open Dispatch, addressed by its Orca session. */
function startChatDispatch(host: QuietWaitHost): string {
  return host.db.createDispatchContext({
    taskId: host.db.createTask({ spec: 'soak the rig', runId: host.runId }).id,
    assigneeHandle: formatOrcaSessionAddress(session()),
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  }).id
}

const GRACE_END = TURN_END + QUIET_WAIT_NOTICE_AFTER_MS
const LATEST = TURN_END + QUIET_WAIT_REPORT_COVERS_MS
const REPORTED = `Its last report to you before that was at ${new Date(TURN_END).toISOString()}.`
const WAITING = 'Orca has seen no new turn from it since'
const UNSEEN = 'has not seen its chat again, so whether its background task survived is unknown'
const IDLE = 'Its chat is idle on that turn'

describe('a chat worker whose turn ends silently in a background wait', () => {
  let host: QuietWaitHost
  let chatDispatch: string

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(TURN_START)
    host = new QuietWaitHost()
    chatDispatch = startChatDispatch(host)
  })

  afterEach(() => {
    host.close()
    vi.useRealTimers()
  })

  /** The chat runtime's working edge (its own ingress) and its status rows on the hook ingress. */
  function openChatTurn(orca: TerminalWorkerTurnStops, agentType: string): void {
    observeChatWorkerWorking(SESSION, host.deps())
    host.post(orca, chatLead(agentType, TURN_START), { from: 'done', to: 'working' })
  }

  /** A chat turn opens, `during` runs inside it, then the turn ends in a wait. */
  function silentChatTurn(agentType: string, during: () => void = () => {}) {
    const orca = host.startOrca()
    openChatTurn(orca, agentType)
    during()
    vi.setSystemTime(TURN_END)
    host.post(orca, chatHeld(agentType))
    return orca
  }

  const workerMail = () =>
    host.db.db
      .prepare('SELECT from_handle FROM messages WHERE to_handle = ? ORDER BY sequence')
      .all(`dispatch:${chatDispatch}`)
      .map((m) => String(m.from_handle))

  function chatHost(
    offered: StructuredAgentSessionRestartCut | null,
    cutByLastRun: boolean,
    offersUnread = false
  ) {
    const offers = new Map(offered ? [[SESSION, offered]] : [])
    const chats: NonNullable<RestartWorkerStopReportDeps['chats']> = {
      cutByLastRun: new Set(cutByLastRun ? [SESSION] : []),
      lineageRoot: (sessionId) => sessionId,
      open: () => Promise.resolve(),
      lastOutput: () => 'Soak launched in the background.',
      offeredCuts: () =>
        offersUnread ? Promise.reject(new Error('offers unreadable')) : Promise.resolve(offers),
      cutOf: (sessionId) => Promise.resolve(offers.get(sessionId) ?? null)
    }
    return chats
  }

  it('wakes the coordinator of a silent Claude chat once, 15 minutes into a 45-minute wait', () => {
    silentChatTurn('claude')
    host.advanceTo(GRACE_END - 1)
    expect(host.quietNotices()).toEqual([])
    host.advanceTo(GRACE_END)
    host.advanceTo(TURN_END + 45 * MINUTE)
    const notices = host.quietNotices()
    expect(notices).toHaveLength(1)
    expect(notices[0].body).toContain('`sleep 1800 && tail -n 50 soak.log`')
    expect(notices[0].body).toContain('I will check the log when it ends.')
    expect(notices[0].body).toContain(WAITING)
    expect(host.notify).toHaveBeenCalledTimes(1)
  })

  it('leaves a Claude chat that wakes itself after its notice to its own turn', () => {
    const orca = silentChatTurn('claude')
    host.advanceTo(GRACE_END)
    // Its task ends 20 minutes in, and the agent takes its own turn for it.
    vi.setSystemTime(TURN_END + 20 * MINUTE)
    host.post(orca, chatIdle('claude'), { from: 'working', to: 'done' })
    vi.setSystemTime(TURN_END + 20 * MINUTE + 2_000)
    host.post(orca, chatLead('claude', TURN_END + 20 * MINUTE + 2_000), {
      from: 'done',
      to: 'working'
    })
    host.advanceTo(TURN_END + 120 * MINUTE)
    expect(workerMail()).toEqual([])
    expect(host.subjects()).toEqual([QUIET_SUBJECT])
  })

  it('keeps the Orca fallback wake and the held finish of a long wait it noticed', () => {
    const orca = silentChatTurn('antigravity')
    host.advanceTo(GRACE_END)
    const endedAt = TURN_END + 20 * MINUTE
    vi.setSystemTime(endedAt)
    host.post(orca, chatIdle('antigravity'), { from: 'working', to: 'done' })
    host.advanceTo(endedAt + SELF_WAKE_FALLBACK_MS)
    expect(workerMail()).toEqual([BACKGROUND_WAKE_SENDER])
    host.advanceTo(endedAt + SELF_WAKE_FALLBACK_MS + AGENT_DONE_QUIET_MS)
    host.advanceTo(TURN_END + 120 * MINUTE)
    expect(workerMail()).toEqual([BACKGROUND_WAKE_SENDER])
    expect(host.subjects()).toEqual([QUIET_SUBJECT, 'Worker stopped without reporting'])
  })

  it('tells the coordinator once of a chat wait a restart left unshown, never that its task runs', async () => {
    silentChatTurn('claude')
    vi.setSystemTime(TURN_END + 5 * MINUTE)
    // The task ran in Orca's process: the restarted chat shows no row for it.
    await host.restart({ [CHAT_PANE]: null })
    host.advanceTo(GRACE_END - 1)
    expect(host.quietNotices()).toEqual([])
    host.advanceTo(GRACE_END)
    host.advanceTo(GRACE_END + 60 * MINUTE)
    const notices = host.quietNotices()
    expect(notices).toHaveLength(1)
    expect(notices[0].body).toContain(UNSEEN)
    expect(notices[0].body).not.toContain(WAITING)

    // Found only after the grace, the restart's replay gets its settle time first.
    host.close()
    vi.setSystemTime(TURN_START)
    host = new QuietWaitHost()
    chatDispatch = startChatDispatch(host)
    silentChatTurn('claude')
    host.timers.forEach((t) => (t.cancelled = true))
    const restartedAt = GRACE_END + 25 * MINUTE
    vi.setSystemTime(restartedAt)
    await host.restart({ [CHAT_PANE]: chatIdle('claude') })
    host.advanceTo(restartedAt + SELF_WAKE_FALLBACK_MS - 1)
    expect(host.quietNotices()).toEqual([])
    host.advanceTo(restartedAt + SELF_WAKE_FALLBACK_MS)
    expect(host.quietNotices().map((n) => n.body.includes(IDLE))).toEqual([true])
  })

  it('sends the waiting notice when the restarted chat’s replay shows the same wait', async () => {
    silentChatTurn('claude')
    vi.setSystemTime(TURN_END + 5 * MINUTE)
    const restarted = await host.restart({ [CHAT_PANE]: null })
    host.post(restarted, chatHeld('claude'))
    host.advanceTo(GRACE_END)
    host.advanceTo(GRACE_END + 60 * MINUTE)
    expect(host.quietNotices().map((n) => n.body.includes(WAITING))).toEqual([true])
  })

  it('sends nothing when the restarted chat continues in a new turn', async () => {
    silentChatTurn('claude')
    vi.setSystemTime(TURN_END + 5 * MINUTE)
    const restarted = await host.restart({ [CHAT_PANE]: null })
    host.post(restarted, chatLead('claude', TURN_END + 6 * MINUTE), { from: 'done', to: 'working' })
    host.advanceTo(TURN_END + 120 * MINUTE)
    expect(host.quietNotices()).toEqual([])
  })

  it('leaves a cut chat to its restart offer: its person, or the cut report, speaks for it', async () => {
    const cut: StructuredAgentSessionRestartCut = {
      cause: 'quit',
      turnId: 'turn_1',
      leadDone: true
    }
    silentChatTurn('claude')
    vi.setSystemTime(TURN_END + 5 * MINUTE)
    // Automatic continuation off: the offer waits on a person, and nobody else tells the coordinator.
    await host.restart({ [CHAT_PANE]: null }, 'incarnation_2', chatHost(cut, false))
    host.advanceTo(TURN_END + 120 * MINUTE)
    expect(host.subjects()).toEqual([])

    // Cut by the run that just ended: its cut report is the coordinator's one message.
    host.close()
    vi.setSystemTime(TURN_START)
    host = new QuietWaitHost()
    chatDispatch = startChatDispatch(host)
    silentChatTurn('claude')
    vi.setSystemTime(TURN_END + 5 * MINUTE)
    await host.restart({ [CHAT_PANE]: null }, 'incarnation_2', chatHost(cut, true))
    host.advanceTo(TURN_END + 120 * MINUTE)
    expect(host.quietNotices()).toEqual([])
    expect(host.subjects()).toHaveLength(1)
  })

  it('stays silent for a chat left to a person even when its seeded row shows the wait', async () => {
    const cut: StructuredAgentSessionRestartCut = {
      cause: 'quit',
      turnId: 'turn_1',
      leadDone: true
    }
    silentChatTurn('claude')
    vi.setSystemTime(TURN_END + 5 * MINUTE)
    const restarted = await host.restart(
      { [CHAT_PANE]: chatHeld('claude') },
      'incarnation_2',
      chatHost(cut, false),
      (seeded) => host.post(seeded, chatHeld('claude'), 'seeded')
    )
    host.post(restarted, chatHeld('claude'))
    host.advanceTo(TURN_END + 120 * MINUTE)
    expect(host.subjects()).toEqual([])
  })

  it('keeps an unseen chat wait’s notice across two restarts before its grace', async () => {
    silentChatTurn('claude')
    vi.setSystemTime(TURN_END + 5 * MINUTE)
    await host.restart({ [CHAT_PANE]: null })
    vi.setSystemTime(TURN_END + 10 * MINUTE)
    await host.restart({ [CHAT_PANE]: null }, 'incarnation_3')
    host.advanceTo(GRACE_END)
    host.advanceTo(GRACE_END + 60 * MINUTE)
    expect(host.quietNotices().map((n) => n.body.includes(UNSEEN))).toEqual([true])
  })

  it('sends after a restart the notice whose send failed before it', async () => {
    silentChatTurn('claude')
    const insert = vi.spyOn(host.db, 'insertMessage').mockImplementationOnce(() => {
      throw new Error('SQLITE_BUSY')
    })
    host.advanceTo(GRACE_END)
    insert.mockRestore()
    expect(host.quietNotices()).toEqual([])
    // Orca restarts before the retry: its unseen chat wait is still owed its notice.
    vi.setSystemTime(GRACE_END + 10_000)
    await host.restart({ [CHAT_PANE]: null })
    host.advanceTo(GRACE_END + 10_000 + SELF_WAKE_FALLBACK_MS)
    expect(host.quietNotices()).toHaveLength(1)
  })

  it('still tells the coordinator of an unshown chat wait when the restart offers cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    silentChatTurn('claude')
    vi.setSystemTime(TURN_END + 5 * MINUTE)
    await host.restart({ [CHAT_PANE]: null }, 'incarnation_2', chatHost(null, false, true))
    host.advanceTo(GRACE_END)
    host.advanceTo(GRACE_END + 60 * MINUTE)
    expect(host.quietNotices().map((n) => n.body.includes(UNSEEN))).toEqual([true])
  })

  it('waits 30 minutes for a chat that reported as its turn ended, live or restored', async () => {
    silentChatTurn('claude', () => {
      vi.setSystemTime(TURN_END)
      host.workerSends('status', 'Soak launched; I will report when it ends.', chatDispatch)
    })
    host.advanceTo(LATEST - 1)
    expect(host.quietNotices()).toEqual([])
    host.advanceTo(LATEST)
    expect(host.quietNotices().map((n) => n.body.includes(REPORTED))).toEqual([true])

    // Restored: a restart 20 minutes in finds the chat unseen; the notice keeps its due.
    host.close()
    vi.setSystemTime(TURN_START)
    host = new QuietWaitHost()
    chatDispatch = startChatDispatch(host)
    silentChatTurn('claude', () => {
      vi.setSystemTime(TURN_END)
      host.workerSends('status', 'Soak launched; I will report when it ends.', chatDispatch)
    })
    vi.setSystemTime(TURN_END + 20 * MINUTE)
    await host.restart({ [CHAT_PANE]: null })
    host.advanceTo(LATEST - 1)
    expect(host.quietNotices()).toEqual([])
    host.advanceTo(LATEST)
    const [notice] = host.quietNotices()
    expect(notice.body).toContain(REPORTED)
    expect(notice.body).toContain(UNSEEN)
    host.advanceTo(TURN_END + 120 * MINUTE)
    expect(host.quietNotices()).toHaveLength(1)
  })

  it('waits for the restart offers before a notice for a wait seen at startup can fire', async () => {
    const cut: StructuredAgentSessionRestartCut = {
      cause: 'quit',
      turnId: 'turn_1',
      leadDone: true
    }
    silentChatTurn('claude')
    host.timers.forEach((t) => (t.cancelled = true))
    let readOffers: () => void = () => {}
    const offersRead = new Promise<void>((resolve) => (readOffers = resolve))
    const chats = chatHost(cut, false)
    const offered = chats.offeredCuts
    chats.offeredCuts = () => offersRead.then(offered)
    const restartedAt = TURN_END + 40 * MINUTE
    vi.setSystemTime(restartedAt)
    // The seeded row shows the wait, long past its due, while the offers are still being read.
    const restarting = host.restart(
      { [CHAT_PANE]: chatHeld('claude') },
      'incarnation_2',
      chats,
      (seeded) => host.post(seeded, chatHeld('claude'), 'seeded')
    )
    // The offers take five minutes to read: no notice goes out meanwhile.
    host.advanceTo(restartedAt + 5 * MINUTE)
    expect(host.subjects()).toEqual([])
    readOffers()
    await restarting
    host.advanceTo(TURN_END + 120 * MINUTE)
    expect(host.subjects()).toEqual([])
  })

  it('sends a wait seen at startup once the restart sweep never reports back, by its bound', async () => {
    silentChatTurn('claude')
    host.timers.forEach((t) => (t.cancelled = true))
    const chats = chatHost(null, false)
    chats.offeredCuts = () => new Promise(() => {})
    const restartedAt = TURN_END + 40 * MINUTE
    vi.setSystemTime(restartedAt)
    void host.restart({ [CHAT_PANE]: chatHeld('claude') }, 'incarnation_2', chats, (seeded) =>
      host.post(seeded, chatHeld('claude'), 'seeded')
    )
    host.advanceTo(restartedAt + 10 * MINUTE - 1)
    expect(host.quietNotices()).toEqual([])
    host.advanceTo(restartedAt + 10 * MINUTE)
    expect(host.quietNotices()).toHaveLength(1)
  })

  const failStep = (): never => {
    throw new Error('sweep step failed')
  }

  /** The sweep stops right after it marks the offers, before it arms any wait. */
  const failAfterMarking = (orca: TerminalWorkerTurnStops) => ({
    backgroundWaitCustody: {
      ...orca.backgroundWaits.custody,
      mark: (...args: Parameters<typeof orca.backgroundWaits.custody.mark>) => {
        orca.backgroundWaits.custody.mark(...args)
        failStep()
      }
    }
  })

  /** A restart 40 minutes in whose sweep fails at a step, the seeded row showing the wait. */
  async function sweepStops(
    offered: StructuredAgentSessionRestartCut | null,
    failing: (orca: TerminalWorkerTurnStops) => Partial<RestartWorkerStopReportDeps>
  ): Promise<number> {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    silentChatTurn('claude')
    host.timers.forEach((t) => (t.cancelled = true))
    const restartedAt = TURN_END + 40 * MINUTE
    vi.setSystemTime(restartedAt)
    await expect(
      host.restart(
        { [CHAT_PANE]: chatHeld('claude') },
        'incarnation_2',
        chatHost(offered, false),
        (seeded) => host.post(seeded, chatHeld('claude'), 'seeded'),
        failing
      )
    ).rejects.toThrow('sweep step failed')
    return restartedAt
  }

  it('leaves a notice to its bound when the sweep stops before it marks the offers', async () => {
    const restartedAt = await sweepStops(null, () => ({ armUsageLimitStall: failStep }))
    host.advanceTo(restartedAt + 10 * MINUTE - 1)
    expect(host.quietNotices()).toEqual([])
    host.advanceTo(restartedAt + 10 * MINUTE)
    expect(host.quietNotices()).toHaveLength(1)
  })

  it('frees only the waits whose offers it marked when the sweep stops after marking', async () => {
    const cut: StructuredAgentSessionRestartCut = {
      cause: 'quit',
      turnId: 'turn_1',
      leadDone: true
    }
    // Marked as a person's to decide before arming failed: silent, past the bound too.
    await sweepStops(cut, failAfterMarking)
    host.advanceTo(TURN_END + 120 * MINUTE)
    expect(host.subjects()).toEqual([])

    // Marked as nobody's to decide while its notice already waited on the sweep: free at once.
    host.close()
    vi.setSystemTime(TURN_START)
    host = new QuietWaitHost()
    chatDispatch = startChatDispatch(host)
    silentChatTurn('claude')
    host.timers.forEach((t) => (t.cancelled = true))
    let readOffers: () => void = () => {}
    const offersRead = new Promise<void>((resolve) => (readOffers = resolve))
    const chats = chatHost(null, false)
    const offered = chats.offeredCuts
    chats.offeredCuts = () => offersRead.then(offered)
    const restartedAt = TURN_END + 40 * MINUTE
    vi.setSystemTime(restartedAt)
    const restarting = host.restart(
      { [CHAT_PANE]: chatHeld('claude') },
      'incarnation_2',
      chats,
      (seeded) => host.post(seeded, chatHeld('claude'), 'seeded'),
      failAfterMarking
    )
    host.advanceTo(restartedAt + 2 * MINUTE)
    expect(host.quietNotices()).toEqual([])
    readOffers()
    await expect(restarting).rejects.toThrow('sweep step failed')
    host.advanceTo(restartedAt + 2 * MINUTE)
    expect(host.quietNotices()).toHaveLength(1)
  })

  /** A chat wait whose turn said `said`, then a restart that finds the chat unseen. */
  async function restoredWords(said: string, legacy?: (db: QuietWaitHost['db']) => void) {
    const orca = host.startOrca()
    openChatTurn(orca, 'claude')
    vi.setSystemTime(TURN_END)
    host.post(orca, chatHeld('claude', { lastAssistantMessage: said }))
    legacy?.(host.db)
    vi.setSystemTime(TURN_END + 5 * MINUTE)
    await host.restart({ [CHAT_PANE]: null })
    host.advanceTo(GRACE_END)
    const notices = host.quietNotices()
    expect(notices).toHaveLength(1)
    return notices[0].body
  }

  const KEY_BODY = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7'
  const KEY = `-----BEGIN PRIVATE KEY-----\n${KEY_BODY}\n${KEY_BODY}\n-----END PRIVATE KEY-----`
  const padTo = (text: string, length: number) =>
    `${text}${' '.repeat(length - text.length - 5)}Done.`

  it('redacts a key block before a stored rest cuts it, so a restored notice never shows it', async () => {
    // Long enough that the stored cut falls inside the block, after its BEGIN line.
    const body = await restoredWords(padTo(`${KEY}\nSoak started.`, 2_000 + 30))
    expect(body).not.toContain(KEY_BODY)
    expect(body).toContain('Done.')
  })

  it('redacts a credential line in restored words', async () => {
    const token = `ghp_${'a1B2'.repeat(9)}`
    const body = await restoredWords(`Soak started with --token ${token}.\nWaiting for it.`)
    expect(body).toContain('[redacted:github-token]')
    expect(body).not.toContain(token)
    expect(body).toContain('Waiting for it.')
  })

  /** An older build's rest: its words cut to the limit first, with no redaction. */
  const legacyRest = (words: string) => (db: QuietWaitHost['db']) =>
    db.db
      .prepare(
        "UPDATE worker_presence SET report = json_remove(json_set(report, '$.lastOutput', ?), '$.quietWaitWords') WHERE dispatch_id = ?"
      )
      .run(words, chatDispatch)

  it('omits an older rest’s words cut at the limit, as a key body left without its BEGIN line', async () => {
    const remainder = padTo(`${KEY_BODY}\n${KEY_BODY}\n-----END PRIVATE KEY-----\n`, 2_000)
    const body = await restoredWords('Soak started.', legacyRest(remainder))
    expect(body).not.toContain(KEY_BODY)
    expect(body).toContain(RESTORED_OUTPUT_OMITTED)
    expect(body).not.toContain('It left no final message.')
  })

  it('shows an older rest’s words kept whole', async () => {
    const body = await restoredWords('Soak started.', legacyRest('Soak at 40%; still waiting.'))
    expect(body).toContain('Soak at 40%; still waiting.')
  })
})
