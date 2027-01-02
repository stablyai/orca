import { standInDispatch } from './host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  commitInputDecision,
  type StructuredAgentSessionAdmitHostInput,
  type withInputOffer
} from './delivery/structured-agent-session-input-admission'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  automationResultNoteBody,
  automationResultNoteClientMessageId,
  automationResultNoteOf,
  makeAutomationResultNote
} from '#shared/bots/automations/bot-automation-result-note'
import { botContextNoteOf } from '#shared/bots/turns/bot-context-note'
import type { NativeChatImageRefBlock } from '#shared/native-chat/native-chat-types'
import { createBotTurnContext } from '../../bots/turns/bot-turn-context'
import { HELD_BOT_RULES } from '../../bots/turns/bot-turn-rules.test-fixture'
import { createCodexDispatchEchoes } from '../../codex/structured/turns/codex-structured-dispatch-echo'
import { codexTurnParams } from '../../codex/structured/turns/codex-structured-message-options'
import { createCodexTurnOpenWaits } from '../../codex/structured/turns/codex-structured-turn-open-wait'
import { acpDispatchPrompt } from '../../acp/turns/acp-prompt-content'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/acp/antigravity-acp-launch-spec'
import { dispatchClaudeTurn } from '../../claude/structured/dispatch/claude-structured-dispatch'
import { claudeDispatchMessageContent } from '../../claude/structured/dispatch/claude-structured-dispatch-content'
import { dispatchPiRpcMessage } from '../../pi/rpc/rpc-message-dispatch'
import { dispatchZcodeTurn } from '../../zcode/structured/turns/zcode-structured-turn-dispatch'
import { beginSubmissionHandover } from './delivery/structured-agent-session-handover'
import { dispatchedBody } from './delivery/structured-agent-session-handover-dispatch'
import { createClaudeJournalTranslator } from '../../claude/structured/journal/claude-structured-journal-translation'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { AgentSessionJournal } from '../agent-session-journal/store/journal-store'
import {
  installConnectorPostNotes,
  notePostsInChat
} from '../../external-conversations/connector-post-note'
import { setStructuredAgentSessionHost } from './host/structured-agent-session-registry'
import type { AgentSessionHandoverContext } from './host/structured-agent-session-host-types'
import { structuredAgentSessionRideAlong } from './structured-agent-session-ride-along'

const FOLDER = '/home/me/.orca/bots/scout'
const MEMORY = join(FOLDER, 'MEMORY.md')
const OLD = '- 2026-11-01 ships on Fridays\n'
const ADDED = '- 2026-11-09 deploys freeze on Fridays'

const words = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})
const MAIL: AgentJournalMessageItem = {
  ...words('Worker report: the build is green.'),
  from: { kind: 'agent', senders: [], orchestration: null }
}

let sends = 0
const submission = (source: string): AgentJournalSubmission => {
  sends += 1
  return {
    clientMessageId: `m${sends}`,
    fence: 1,
    payloadFingerprint: `fp-${sends}`,
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    source: { kind: source },
    submittedAt: sends,
    resolvedAt: null
  }
}

/** A running bot chat; each send goes through the ride-along as the handover runs it. */
function chat() {
  const files = new Map([
    [join(FOLDER, 'SOUL.md'), 'Be brief.'],
    [MEMORY, OLD]
  ])
  const fs = {
    readText: async (path: string) => files.get(path) ?? null,
    replaceText: async () => false,
    writeText: async () => false
  }
  const turnContext = createBotTurnContext(fs)
  turnContext.launched(
    's1',
    'bot-1',
    FOLDER,
    { soul: 'Be brief.', memory: OLD },
    true,
    HELD_BOT_RULES,
    false
  )
  const rows: { clientMessageId: string; body: AgentJournalItemBody }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the ride-along reads only these two members.
  const journal = {
    appendItem: async (identity: { clientMessageId: string }, body: AgentJournalItemBody) => {
      rows.push({ clientMessageId: identity.clientMessageId, body })
    },
    reads: { automationResultNotes: async () => ({ items: [], submissions: [] }) }
  } as unknown as AgentSessionHandoverContext['journal']
  return {
    rows,
    edit: () => files.set(MEMORY, `${OLD}${ADDED}\n`),
    editSoul: (soul = 'Be loud.') => files.set(join(FOLDER, 'SOUL.md'), soul),
    compacted: () => turnContext.compacted?.('s1'),
    /** What the agent is sent; `taken: false`, the send was refused before the agent took it. */
    send: async (
      body: AgentJournalMessageItem,
      source = 'user',
      {
        taken = true,
        scope = AGENT_JOURNAL_THREAD_SCOPE
      }: { taken?: boolean; scope?: AgentJournalTurnScope } = {}
    ) => {
      const sent = submission(source)
      const ride = structuredAgentSessionRideAlong(
        { sessionId: 's1', journal, turnContext },
        sent,
        body
      )
      await ride.claim(1, scope)
      const outgoing = ride.outgoing(body)
      if (taken) {
        await ride.taken(1)
      }
      return { blocks: outgoing.blocks, id: sent.clientMessageId, outgoing }
    }
  }
}

const text = (blocks: AgentJournalMessageItem['blocks']): string =>
  blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')

it("a taken send writes the change's row, and the next send carries nothing", async () => {
  const bot = chat()
  bot.edit()
  const { id } = await bot.send(MAIL, 'agent')

  expect(bot.rows.map((row) => row.clientMessageId)).toEqual([`turn-context:${id}`])
  const row = bot.rows[0]?.body
  expect(row?.kind === 'status' && botContextNoteOf(row)?.changed).toEqual(['memory'])
  expect((await bot.send(MAIL, 'agent')).blocks).toEqual(MAIL.blocks)
})

it('a refused send leaves the change for the next send', async () => {
  const bot = chat()
  bot.edit()
  await bot.send(MAIL, 'agent', { taken: false })

  expect(bot.rows).toEqual([])
  expect(text((await bot.send(MAIL, 'agent')).blocks)).toContain(ADDED)
})

const codexParams = (
  runningVersion: string | null,
  { outgoing }: { outgoing: AgentJournalMessageItem }
) =>
  codexTurnParams(
    {
      threadId: 'thread',
      options: new Map(),
      dispatchEchoes: createCodexDispatchEchoes(),
      connection: { request: async () => ({}) },
      turnOpenWaits: createCodexTurnOpenWaits(),
      launchedCli: { runningVersion }
    },
    outgoing
  )

// Otherwise a bot goes on under standing instructions its owner has replaced.
it('gives Codex a changed SOUL.md above the message, anew after each compaction', async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 10, 9), toFake: ['Date'] })
  const bot = chat()
  bot.edit()
  bot.editSoul()
  const changed = codexParams('0.175.0', await bot.send(words('Hello')))
  expect(changed.additionalContext?.orca_soul).toEqual({
    kind: 'application',
    value: expect.stringMatching(/Be loud\.\n\n\[Sent 2026-11-09T00:00:00\.000Z\]$/)
  })
  expect(JSON.stringify(changed.input)).not.toContain('Be loud.')
  expect(JSON.stringify(changed.input)).toContain(ADDED)
  expect(JSON.stringify(changed.input)).toContain('Hello')
  expect(codexParams('0.175.0', await bot.send(words('Again')))).toEqual({
    input: [{ type: 'text', text: 'Again' }]
  })

  bot.compacted()
  vi.setSystemTime(Date.UTC(2026, 10, 10))
  const after = codexParams('0.175.0', await bot.send(words('More')))
  expect(after.additionalContext?.orca_soul?.value).toContain('Be loud.')
  expect(after.additionalContext).not.toEqual(changed.additionalContext)
})

it.each(['0.174.0', null])('Codex %s is told a changed SOUL.md in the message', async (version) => {
  const bot = chat()
  bot.editSoul()
  const { additionalContext, input } = codexParams(version, await bot.send(words('Hello')))
  expect(additionalContext).toBeUndefined()
  expect(JSON.stringify(input)).toContain('Be loud.')
})

// Otherwise the replaced instructions, still above the message, win over it.
it('points Codex to the message for a SOUL.md too long to go above it', async () => {
  const bot = chat()
  bot.editSoul(`Be loud.\n${'x'.repeat(40_000)}`)
  const { additionalContext, input } = codexParams('0.175.0', await bot.send(words('Hello')))
  expect(JSON.stringify(input)).toContain('Be loud.')
  expect(additionalContext?.orca_soul?.kind).toBe('application')
  expect(additionalContext?.orca_soul?.value).toContain('the newest one is in the message')
})

// Dispatch compares by identity, so a copy counts as a changed message.
it.each([
  ['claude', claudeDispatchMessageContent, [{ type: 'text', text: 'See:\nthem: /plan now' }]],
  [
    'codex',
    async (outgoing: AgentJournalMessageItem) => codexParams('0.175.0', { outgoing }),
    {
      input: [
        { type: 'text', text: 'See:' },
        { type: 'text', text: 'them: /plan now' }
      ]
    }
  ],
  [
    'antigravity',
    (outgoing: AgentJournalMessageItem) =>
      acpDispatchPrompt(outgoing, {
        spec: ANTIGRAVITY_LAUNCH_SPEC,
        connection: { initialize: async () => ({ protocolVersion: 1, agentCapabilities: {} }) },
        cwd: '/'
      }),
    [
      { type: 'text', text: 'See:\n' },
      { type: 'text', text: 'them: /\u200bplan now' }
    ]
  ]
])('hands %s the message itself when nothing rides along', async (_agent, build, prompt) => {
  const body: AgentJournalMessageItem = {
    ...words('See:'),
    blocks: [
      { type: 'text', text: 'See:' },
      { type: 'text', text: 'them: /plan now' }
    ],
    quoted: [[5, 20]]
  }
  const dispatched = dispatchedBody(body, (await chat().send(body)).outgoing)
  expect(dispatched.body).toBe(body)
  expect(await build(dispatched.body)).toEqual(prompt)
})

afterEach(() => vi.useRealTimers())

type Dispatch = Parameters<typeof withInputOffer>[0]

/** A bot's chat on a real journal, which `restart` closes and opens again. */
async function chatOnDisk() {
  const directory = await mkdtemp(join(tmpdir(), 'orca-own-post-'))
  const record = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'dm' }))
  const { sessionId } = record
  const open = async () =>
    AgentSessionJournal.open({
      database: await openTestAgentSessionDatabase(directory),
      identity: {
        sessionId,
        workspaceId: record.location.workspaceId,
        hostId: 'local',
        agent: 'claude',
        providerHandle: null
      }
    })
  let journal = await open()
  const close = async () => {
    await journal.close()
    await closeTestAgentSessionDatabase(directory)
  }
  onTestFinished(async () => {
    setStructuredAgentSessionHost(null)
    await close()
    await rm(directory, { recursive: true, force: true })
  })
  const store = { getConversation: () => ({ ...record, currentFence: 1 }) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: noting a post reads only these members.
  setStructuredAgentSessionHost({
    deps: { store },
    conversation: async () => ({ journal })
  } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the chat is given, so only the bots are read.
  installConnectorPostNotes({ getBots: () => [{ id: 'bot-1', name: 'Nora' }] } as never)
  return {
    result: (result: string, resultWithPages?: string) =>
      journal.appendItem(
        { provider: 'orca', clientMessageId: automationResultNoteClientMessageId('run-1') },
        automationResultNoteBody(
          makeAutomationResultNote({
            automationId: 'a1',
            automationName: 'Nightly',
            botName: 'Nora',
            runId: 'run-1',
            trigger: 'schedule',
            outcome: 'finished',
            result,
            resultWithPages,
            at: 1
          })
        ),
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      ),
    /** Hands `body` over as the host does; returns the words the provider's dispatch was given. */
    handOver: async (body: AgentJournalMessageItem, dispatch: Dispatch) => {
      const sent = submission('user')
      const { clientMessageId } = sent
      await journal.appendSubmission({
        clientMessageId,
        fence: 1,
        payloadFingerprint: sent.payloadFingerprint,
        origin: 'client',
        source: { kind: 'user' },
        handoverRecorded: true,
        body
      })
      const given: string[] = []
      const handover = await beginSubmissionHandover(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: without host hooks the handover reads only these members.
        {
          sessionId,
          journal,
          fence: 1,
          record: () => record,
          readWork: async () => ({ activeTurn: null, working: false }),
          admitFreshInput: (async (decide, _signal, owner) => {
            const decision = decide('own', false)
            if (decision.kind === 'write') {
              await owner.claim(1)
            }
            return commitInputDecision(decision)
          }) satisfies StructuredAgentSessionAdmitHostInput,
          adapter: {
            dispatch: standInDispatch(async (input) => {
              given.push(text(input.body.blocks))
              return dispatch(input)
            })
          }
        } as unknown as AgentSessionHandoverContext,
        (await journal.reads.submission(clientMessageId))!,
        () => true,
        () => false
      )
      await handover?.run((resolve) => resolve())
      return {
        given: given.join(),
        state: (await journal.reads.submission(clientMessageId))?.dispatchState
      }
    },
    restart: async () => {
      await close()
      journal = await open()
    },
    note: (...texts: string[]) =>
      notePostsInChat(
        'telegram',
        { sessionId, bot: { kind: 'bot', botId: 'bot-1' } },
        texts.map((said, at) => ({ id: said, botId: 'bot-1', text: said, at, from: 'home' }))
      ),
    /** The results as a client draws them, pages and all. */
    drawn: async () => {
      const { items } = await journal.reads.automationResultNotes()
      return items.map(({ body }) => automationResultNoteOf(body)?.resultWithPages)
    },
    /** The posts whose row may say that the bot read them. */
    saidRead: async () => {
      const { items } = await journal.reads.automationResultNotes()
      const notes = items.flatMap(({ body }) =>
        body.kind === 'status' ? (automationResultNoteOf(body) ?? []) : []
      )
      return notes.filter((note) => note.readWith && !note.untold).map((note) => note.result)
    },
    /** The posts the agent is told of with the person's `answer`. */
    told: async (answer: string) => {
      const body = words(answer)
      const ride = structuredAgentSessionRideAlong({ sessionId, journal }, submission('user'), body)
      await ride.claim(1, AGENT_JOURNAL_THREAD_SCOPE)
      await ride.markRead(1)
      return text(ride.outgoing(body).blocks).match(/Post \d+\?/g) ?? []
    }
  }
}

it('tells the bot its own first message once, also when Orca restarts around the answer', async () => {
  const bot = await chatOnDisk()
  await bot.note('Post 1?')
  await bot.restart()
  // The same post can be handed over again, as when it is remembered for a topic too.
  await bot.note('Post 1?')
  expect(await bot.told('Yes')).toEqual(['Post 1?'])
  await bot.restart()
  await bot.note('Post 1?')
  expect(await bot.told('Thanks')).toEqual([])
})

it('tells the bot the 5 newest of its own messages, and never the older ones later', async () => {
  const bot = await chatOnDisk()
  await bot.note(...Array.from({ length: 40 }, (_, index) => `Post ${index + 1}?`))
  const newest = ['Post 36?', 'Post 37?', 'Post 38?', 'Post 39?', 'Post 40?']
  expect(await bot.told('Yes')).toEqual(newest)
  await bot.restart()
  expect(await bot.told('And thanks')).toEqual([])
  expect(await bot.saidRead()).toEqual(newest)
})

const missing = { type: 'image-ref' as const, path: join(tmpdir(), 'orca-missing', 'shot.png') }
const REFUSALS: [string, NativeChatImageRefBlock, Dispatch][] = [
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refused before the session is read.
  ['claude', missing, (input) => dispatchClaudeTurn({} as never, input)],
  [
    'pi',
    missing,
    (input) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refused before any other member is read.
      const session = { shrinksImages: true } as never
      return dispatchPiRpcMessage(session, input, { warn: () => {}, error: () => {} }, () => true)
    }
  ],
  [
    'zcode',
    missing,
    (dispatch) => {
      const lane = { openTurnId: null, translator: { forgetSend: () => {} } }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refused before any other member is read.
      return dispatchZcodeTurn({ dispatch, lane } as never)
    }
  ],
  [
    // ACP names a missing file in words instead; it refuses a picture it has no file for.
    'antigravity',
    { type: 'image-ref', url: 'https://example.com/shot.png' },
    async (input) => {
      const prompt = await acpDispatchPrompt(input.body, {
        spec: ANTIGRAVITY_LAUNCH_SPEC,
        connection: { initialize: async () => ({ protocolVersion: 1, agentCapabilities: {} }) },
        cwd: '/'
      })
      return Array.isArray(prompt) ? { state: 'admitted' } : { state: 'rejected', ...prompt }
    }
  ]
]
const takes: Dispatch = async ({ clientMessageId }) => ({
  state: 'accepted',
  providerIdentity: { provider: 'orca', clientMessageId: `taken:${clientMessageId}` }
})

// Otherwise the result is lost: it counts as read by an agent that never got it.
it.each(REFUSALS)(
  'gives %s a result again after it refused the picture',
  async (_agent, picture, refuse) => {
    const bot = await chatOnDisk()
    await bot.result('Build is green')
    const answer = words('Look')
    const refused = await bot.handOver({ ...answer, blocks: [...answer.blocks, picture] }, refuse)
    expect(refused).toEqual({ given: expect.stringContaining('Build is green'), state: 'rejected' })
    expect((await bot.handOver(words('And now?'), takes)).given).toContain('Build is green')
    expect(await bot.handOver(words('Thanks'), takes)).toEqual({
      given: 'Thanks',
      state: 'accepted'
    })
  }
)

it("keeps a result's page after the agent read its words, which never name it", async () => {
  const bot = await chatOnDisk()
  const page = 'Build is green\n\n::orca-visual{file="report.html"}'
  await bot.result('Build is green', page)
  const { given } = await bot.handOver(words('And now?'), takes)
  expect(given).toContain('Build is green')
  expect(given).not.toContain('orca-visual')
  await bot.restart()
  expect(await bot.drawn()).toEqual([page])
})

it('names a quota-stopped workflow run until it is resumed or the chat succeeds', async () => {
  const LIMIT = "You've hit your session limit · resets 6:13pm (Asia/Singapore)"
  vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 })
  const directory = await mkdtemp(join(tmpdir(), 'orca-limited-workflow-'))
  const database = await openTestAgentSessionDatabase(directory)
  const record = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: 'limited' }))
  record.provider = 'claude'
  const { sessionId } = record
  const journal = await AgentSessionJournal.open({
    database,
    identity: {
      sessionId,
      workspaceId: record.location.workspaceId,
      hostId: 'local',
      agent: 'claude',
      providerHandle: null
    }
  })
  try {
    let writes: Promise<unknown> = Promise.resolve()
    const claude = createClaudeJournalTranslator({
      sink: {
        appendItem: (identity, body, options) => {
          writes = writes.then(() => journal.appendItem(identity, body, { ...options, fence: 1 }))
        },
        appendTombstone: () => {},
        publish: () => {}
      }
    })
    let uuid = 0
    const says = (message: Record<string, unknown>, startsTurn = false) => {
      claude.handle({
        type: 'message',
        sessionId,
        observedAt: Date.now(),
        message: {
          session_id: 'claude-session',
          parent_tool_use_id: null,
          uuid: `frame-${++uuid}`,
          ...message
        },
        ...(startsTurn ? { startsTurn } : {})
      })
    }
    const ask = (text: string) =>
      says({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }, true)
    const launch = (id: string, resumeFromRunId?: string) => {
      const tool = `toolu_${id}`
      const runId = resumeFromRunId ?? `wf_${id}`
      const task = { type: 'system', task_id: id, tool_use_id: tool }
      says({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'tool_use',
              id: tool,
              name: 'Workflow',
              input: { scriptPath: `/w/${id}.js`, resumeFromRunId }
            }
          ]
        }
      })
      says({
        ...task,
        subtype: 'task_started',
        task_type: 'local_workflow',
        description: resumeFromRunId ? 'Retry' : 'Audit the routes'
      })
      says({
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: tool,
              content: `Workflow launched in background. Task ID: ${id}\nRun ID: ${runId}\nTo resume after editing the script, with the same args if this run had any: Workflow({scriptPath: "/w/${id}.js", resumeFromRunId: "${runId}"}) — agent() calls return cached results.`
            }
          ]
        }
      })
      return task
    }
    const limited = (task: ReturnType<typeof launch>) => {
      says({
        ...task,
        subtype: 'task_progress',
        workflow_progress: [
          { type: 'workflow_agent', index: 1, label: 'api', state: 'done' },
          { type: 'workflow_agent', index: 2, label: 'web', state: 'error', error: LIMIT }
        ]
      })
      says({ ...task, subtype: 'task_updated', patch: { status: 'completed' } })
      says({ ...task, subtype: 'task_notification', status: 'completed', summary: 'Completed' })
      says({ type: 'result', subtype: 'success', is_error: true, result: LIMIT })
    }
    const continuedRuns = async () => {
      await writes
      const body = words(
        'Continue where you left off. Retry with the same models you were using, including for subagents.'
      )
      const ride = structuredAgentSessionRideAlong(
        { sessionId, journal, record: () => record },
        submission('user'),
        body
      )
      await ride.claim(1, AGENT_JOURNAL_THREAD_SCOPE)
      return [...text(ride.outgoing(body).blocks).matchAll(/resumeFromRunId: "([^"]+)"/g)].map(
        (match) => match[1]
      )
    }

    // All frames share a clock tick. Only the launch succeeded, not the reply to the notice.
    ask('audit the routes')
    const first = launch('one')
    says({ type: 'result', subtype: 'success', is_error: false, result: 'started' })
    limited(first)
    expect(await continuedRuns()).toEqual(['wf_one'])

    ask('resume the audit')
    limited(launch('two', 'wf_one'))
    expect(await continuedRuns()).toEqual(['wf_one'])

    ask('leave the audit')
    says({ type: 'result', subtype: 'success', is_error: false, result: 'fine' })
    expect(await continuedRuns()).toEqual([])
  } finally {
    await journal.close()
    await closeTestAgentSessionDatabase(directory)
    await rm(directory, { recursive: true, force: true })
  }
})
