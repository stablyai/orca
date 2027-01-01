import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { acpLaunchInstructions } from '../../acp/launch/acp-instructions'
import { acpInstructionsLaunchFields } from '../../acp/launch/acp-visuals-instructions'
import { FakeAcpChild } from '../../acp/process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../../acp/process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from '../../acp/session/acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from '../../acp/session/acp-structured-session-adapter'
import { resolveAcpLaunchResume } from '../../acp/session/start/acp-session-reopen-failure'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { agentSessionInstructionsContext } from '../../runtime/agent-session/records/agent-session-instructions-receipt'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_SESSION as SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionBotContextKeys } from '#shared/agent-session/lifecycle/agent-session-record'
import { botContextNoteOf } from '#shared/bots/turns/bot-context-note'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { botSessionInstructions } from '../chats/bot-session-instructions'
import { createBotTurnContext } from './bot-turn-context'
import { createBotTurnNotes } from './bot-turn-notes'
import { botRulesBlock } from './bot-preamble'
import { TAKEN } from './bot-turn-rules.test-fixture'

const FOLDER = '/home/me/.orca/bots/scout'
const HELLO: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'hi' }]
}
const MAIL: AgentJournalMessageItem = {
  ...HELLO,
  from: { kind: 'agent', senders: [], orchestration: null }
}
type TurnKind = 'person' | 'mail'

/** A bot chat whose agent resumes; a turn says whether it carried SOUL.md and what its row names.
 *  A person's turn takes `plan`; mail, like any turn the ride-along doesn't go with, `launchUpdate`. */
function bot(
  soul: string,
  memory: string,
  kind: TurnKind = 'person',
  reads: {
    recentChats?: Parameters<typeof createBotTurnContext>[6]
    unanswered?: Parameters<typeof createBotTurnContext>[7]
    recordedKeys?: AgentSessionBotContextKeys
    recordedRules?: string
  } = {}
) {
  const files = new Map([
    [join(FOLDER, 'SOUL.md'), soul],
    [join(FOLDER, 'MEMORY.md'), memory]
  ])
  const fs = {
    readText: async (path: string) => files.get(path) ?? null,
    listNames: async (folder: string) =>
      [...files.keys()].filter((path) => dirname(path) === folder).map((path) => basename(path)),
    replaceText: async () => false,
    writeText: async () => false
  }
  const context = createBotTurnContext(
    fs,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    reads.recentChats,
    reads.unanswered
  )
  let instructionsKey = reads.recordedRules
  let botContextKeys = reads.recordedKeys
  const launch = async (chain: unknown[]) => {
    await botSessionInstructions(
      context,
      [
        {
          id: 'b1',
          name: 'Scout',
          agent: 'claude',
          folderWorkspaceId: 'home',
          choices: BOT_WORK_CHOICE_DEFAULTS
        }
      ],
      {
        sessionId: 's1',
        provider: 'claude',
        instructionsKey,
        botContextKeys,
        location: { workspaceId: folderWorkspaceKey('home') },
        providerHandleChain: chain,
        instructionsEachStart: false
      },
      FOLDER,
      null,
      fs
    )
    if (chain.length === 0) {
      const launched = context.launchedInstructions?.('s1')
      instructionsKey = launched?.key
      botContextKeys = launched?.botContextKeys
    }
    // The launch's read of memory/ lands after it.
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  const chat = {
    write: (name: string, text: string) => files.set(join(FOLDER, name), text),
    recorded: () => ({ instructionsKey, botContextKeys }),
    started: () => launch([]),
    resumed: () => launch([{ nativeId: 'c1' }]),
    compacted: () => {
      context.compacted?.('s1')
      botContextKeys = undefined
    },
    /** `taken: false`: the agent died before it took the turn. `held`: the record's rules receipt,
     *  which a rewind drops. */
    send: async (taken = true, turnKind = kind, held?: string | null) => {
      const plan =
        turnKind === 'person'
          ? await context.plan('s1', HELLO, held)
          : ((await context.launchUpdate?.('s1', MAIL, held)) ?? null)
      if (taken && plan) {
        if (plan.instructionsKey !== undefined) {
          instructionsKey = plan.instructionsKey
        }
        if (plan.botContextKeys) {
          botContextKeys = { ...botContextKeys, ...plan.botContextKeys }
        }
        plan.given(TAKEN)
      }
      return plan
    },
    turn: async (taken = true, turnKind = kind) => {
      const plan = await chat.send(taken, turnKind)
      return {
        soulSent: plan?.text.includes(files.get(join(FOLDER, 'SOUL.md')) ?? '') ?? false,
        named: plan?.note ? (botContextNoteOf(plan.note)?.changed ?? []) : []
      }
    }
  }
  return chat
}

it.each(['person', 'mail'] as const)(
  'a resumed agent skips unchanged files on a %s turn, sends edits once, and re-sends after compaction',
  async (kind) => {
    const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind)
    await chat.started()
    expect(await chat.turn()).toEqual({ soulSent: false, named: [] })
    // Unchanged across idle eviction sends nothing extra.
    await chat.resumed()
    expect(await chat.turn()).toEqual({ soulSent: false, named: [] })

    // Edited while the agent was stopped; a turn nobody took doesn't use the update up.
    chat.write('SOUL.md', 'Be brief. And kind.')
    await chat.resumed()
    expect(await chat.turn(false)).toEqual({ soulSent: true, named: ['soul'] })
    await chat.resumed()
    expect(await chat.turn()).toEqual({ soulSent: true, named: ['soul'] })
    await chat.resumed()
    expect(await chat.turn()).toEqual({ soulSent: false, named: [] })

    chat.write('MEMORY.md', '- 2026-11-01 ships on Fridays\n- 2026-11-02 likes tea')
    await chat.resumed()
    expect(await chat.turn()).toEqual({ soulSent: false, named: ['memory'] })

    // Compaction clears what the agent holds so the next turn re-sends current SOUL.md once.
    chat.compacted()
    expect(await chat.turn()).toEqual({ soulSent: true, named: [] })
    expect(await chat.turn()).toEqual({ soulSent: false, named: [] })

    // An Orca restart with persisted keys skips unchanged files.
    const { instructionsKey, botContextKeys } = chat.recorded()
    const restarted = bot(
      'Be brief. And kind.',
      '- 2026-11-01 ships on Fridays\n- 2026-11-02 likes tea',
      kind,
      { recordedRules: instructionsKey, recordedKeys: botContextKeys }
    )
    await restarted.resumed()
    expect(await restarted.turn()).toEqual({ soulSent: false, named: [] })

    // Legacy record saved before this change (no stored keys) sends once and never crashes.
    const legacy = bot('Be brief.', '- 2026-11-01 ships on Fridays', kind)
    await legacy.resumed()
    expect(await legacy.turn()).toEqual({ soulSent: true, named: ['soul', 'memory'] })
    expect(await legacy.turn()).toEqual({ soulSent: false, named: [] })
  }
)

it('after compaction, whichever turn comes first resends the files, and only once', async () => {
  const chat = bot('Be brief.', '- 2026-11-01 ships on Fridays')
  await chat.started()
  chat.compacted()
  await chat.resumed()
  expect(await chat.turn(true, 'mail')).toEqual({ soulSent: true, named: [] })
  expect(await chat.turn(true, 'person')).toEqual({ soulSent: false, named: [] })
})

it('keeps owner chats private and scopes even identical work to the current audience', async () => {
  let account = 'kim'
  const { recentChats } = createBotTurnNotes({
    audience: () => ({ kind: 'teammates', people: [{ accountId: account, name: account }] }),
    agent: () => 'claude',
    recentChats: async () => ({ key: 'a', text: 'Owner chat' }),
    activeWork: async () => ({ key: '1', text: 'Build' }),
    choices: () => BOT_WORK_CHOICE_DEFAULTS,
    bot: () => null,
    stoppedItem: () => async () => ({ next: null, again: [] })
  })
  const chat = bot('Scout', '', 'person', { recentChats })
  await chat.started()
  expect((await chat.send())?.text).toBe('Build')
  expect(await chat.send()).toBeNull()
  account = 'lee'
  expect((await chat.send())?.text).toBe('Build')
})

// Told that its opening instructions are current when they are not, a bot goes on under replaced rules.
it('tells a compacted Codex bot its opening rules are current only when they are', async () => {
  const owner = { name: 'Scout', choices: BOT_WORK_CHOICE_DEFAULTS }
  const files = { soul: 'Be brief.', memory: '- 2026-11-01 ships on Fridays' }
  const readText = async (path: string) => (path.endsWith('SOUL.md') ? files.soul : files.memory)
  const none = undefined
  const context = createBotTurnContext(
    { readText, replaceText: async () => false, writeText: async () => false },
    ...([none, none, none, none, none, none, none] as const),
    () => owner
  )
  let held: string | null = null
  const launch = (created: boolean) =>
    context.launched(
      's1',
      'b1',
      FOLDER,
      files,
      created,
      {
        block: botRulesBlock('codex', owner, []),
        agent: 'codex',
        name: owner.name,
        delivered: created,
        recorded: held,
        rebuilt: false
      },
      !created
    )
  const opened = (created: boolean) =>
    context.openedInstructions?.('s1', { context: 'C1', source: 'opening-or-launch', created })
  const rules = async (at = 'C1') => {
    const plan = await context.plan('s1', HELLO, held, 'm1', at)
    plan?.given(TAKEN)
    held = plan?.instructionsKey ?? held
    return plan?.standing?.rules
  }
  const compacted = () => {
    held = null
    context.compacted?.('s1', undefined, 'C1')
    return rules()
  }
  const whole = expect.stringContaining('Your name is Juno.')
  const current = expect.stringMatching(/^\[Orca: Your name .* are current\./)

  launch(true)
  opened(true)
  await rules()
  owner.name = 'Juno'
  expect(await rules()).toEqual(whole)
  expect(await compacted()).toEqual(whole)
  expect(await compacted()).toEqual(whole)
  owner.name = 'Scout'
  expect(await compacted()).toEqual(current)

  owner.name = 'Juno'
  launch(false)
  opened(false)
  expect(await rules()).toEqual(whole)
  expect(await compacted()).toEqual(current)
  held = null
  expect(await rules('C2')).toEqual(whole)

  launch(false)
  context.openedInstructions?.('s1', null)
  expect(await compacted()).toEqual(whole)

  // The new process brings the new rules only with the next compaction, and the last turn was refused.
  launch(false)
  opened(false)
  held = null
  context.compacted?.('s1', undefined, 'C1')
  await context.plan('s1', HELLO, held, 'm2', 'C1')
  owner.name = 'Nova'
  launch(false)
  opened(false)
  expect(await rules()).toEqual(expect.stringContaining('Your name is Nova.'))
  expect(await compacted()).toEqual(current)
})

it.each(['resume', 'replace', 'supersede', 'replacement without prompt'] as const)(
  'sends edited Grok bot files once across a session %s',
  async (mode) => {
    let rig: QueuedMessageTestRig | undefined
    const spec = acpLaunchSpecFor('grok')!
    const definition = acpStructuredAgentDefinition(spec)
    const location = {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey('home'),
      workspaceKind: 'folder' as const
    }
    const turnContext = createBotTurnContext(localBotHomeFilesystem)
    const bot = {
      id: 'b1',
      name: 'Pip',
      agent: 'grok',
      folderWorkspaceId: 'home',
      choices: BOT_WORK_CHOICE_DEFAULTS
    }
    const agents: AcpScriptedAgent[] = []
    let home = ''
    const launch = async () => {
      const record = rig?.store.getRecord(SESSION)
      const providerHandleChain = record?.providerHandleChain ?? []
      const text = await botSessionInstructions(
        turnContext,
        [bot],
        {
          ...(record ?? { sessionId: SESSION, provider: 'grok', location, providerHandleChain }),
          instructionsEachStart: definition.instructionsEachStart
        },
        home
      )
      const instructions = await acpLaunchInstructions(spec, home, {
        sessionId: SESSION,
        text,
        cwd: home,
        env: {}
      })
      return {
        spec,
        command: spec.command,
        prefixArgs: [],
        args: [],
        cwd: home,
        env: {},
        envToDelete: [],
        fullAccess: false,
        ...acpInstructionsLaunchFields(
          mode === 'replacement without prompt' && providerHandleChain.length > 0
            ? null
            : instructions
        ),
        resume: await resolveAcpLaunchResume({
          agent: 'grok',
          sessionId: SESSION,
          dialect: spec.dialect,
          providerHandleChain,
          savedSession: {
            hasProviderTurn: (id, nativeId) => rig!.journal(id).reads.hasProviderTurn(nativeId)
          }
        })
      }
    }
    const adapter = new AcpStructuredSessionAdapter({
      spec,
      resolveLaunch: launch,
      readLaunch: launch,
      dataDirectory: tmpdir(),
      readProcessStartTime: async () => 1,
      connect: (input, options) => {
        const agent = new AcpScriptedAgent()
        agents.push(agent)
        agent.on('initialize', (frame) =>
          agent.reply(frame, { protocolVersion: 1, agentCapabilities: { loadSession: true } })
        )
        for (const method of ['_x.ai/task/kill', '_x.ai/subagent/cancel']) {
          agent.on(method, (frame) => agent.fail(frame, -32601, 'unsupported'))
        }
        agent.on('session/load', (frame) =>
          mode === 'resume'
            ? agent.reply(frame, {})
            : agent.fail(frame, -32002, 'Session not found')
        )
        agent.on('session/new', (frame) =>
          agent.reply(frame, { sessionId: `grok-${agents.length}` })
        )
        agent.on('session/prompt', (frame) => agent.reply(frame, { stopReason: 'end_turn' }))
        return new FakeAcpChild(input, options, agent)
      },
      onEvent: (event) => rig?.host.handleAdapterEvent(event),
      onDispatchSettledLate: (settlement) => rig?.host.mutations.settleLateDispatch(settlement)
    })
    const registry = new StructuredAgentRegistry([{ definition, adapter }])
    const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
    const write = (soul: string, memory: string) => {
      writeFileSync(join(home, 'SOUL.md'), soul)
      writeFileSync(join(home, 'MEMORY.md'), memory)
    }
    try {
      rig = await createQueuedMessageTestRig({
        location,
        attach: {
          provider: 'grok',
          agent: 'grok',
          providerHandle: undefined,
          accountHome: { variable: 'GROK_HOME', path: join(tmpdir(), 'agent-account') }
        },
        hostDeps: { agents: registry, adapter: router, turnContext },
        beforeAttach: (_host, root) => {
          home = root
          write('Be brief.', '- 2026-11-01 initial note')
        }
      })
      const chat = rig
      const send = async (words: string) => {
        const fence = chat.store.getRecord(SESSION)!.lease.runtimeFence
        const sent = chat.send(words, undefined, { fence })
        expect(await sent.result).toMatchObject({ ok: true })
        await eventually(async () => {
          expect(await chat.submission(sent.id)).toMatchObject({ dispatchState: 'accepted' })
          expect(chat.host.collaboratorsForTests().runtimeState.hasDeliveryWork(SESSION)).toBe(
            false
          )
        })
        const frame = agents.at(-1)!.frames.findLast((f) => f.method === 'session/prompt')
        const { prompt } = z
          .object({ prompt: z.array(z.object({ text: z.string() })) })
          .parse(frame?.params)
        const text = prompt.map((part) => part.text).join('\n')
        expect(text).toContain(words)
        return text
      }
      if (mode !== 'supersede') {
        await send('First turn')
      }
      // An unsaved session has no first turn to wait for the handle to commit.
      await eventually(() =>
        expect(chat.store.getRecord(SESSION)!.providerHandleChain).toHaveLength(1)
      )
      await rig.host.close(SESSION, 'evict')
      const memory = '- 2026-11-02 ship on Fridays'
      write('Include the deploy SHA.', memory)
      const next = await send('Back again')
      const head = rig.store.getRecord(SESSION)!.providerHandleChain.at(-1)!
      const frames = agents.at(-1)!.frames
      expect(frames.find((f) => f.method === 'session/load')?.params).toMatchObject({
        sessionId: 'grok-1'
      })
      if (mode === 'resume') {
        expect(head.origin).toBe('resumed')
        expect(next).toContain('deploy SHA')
        expect(next).toContain('ship on Fridays')
        return
      }
      expect(head).toMatchObject(
        mode !== 'supersede'
          ? { origin: 'created', replaces: { reason: 'restore-failed' } }
          : { origin: 'created', supersedesKey: expect.any(String) }
      )
      const opened = frames.find((f) => f.method === 'session/new')
      if (mode === 'replacement without prompt') {
        expect(opened?.params).not.toHaveProperty('_meta.rules')
        expect(next).toContain('deploy SHA')
        expect(next).toContain('ship on Fridays')
        return
      }
      const { _meta } = z.object({ _meta: z.object({ rules: z.string() }) }).parse(opened?.params)
      expect(_meta.rules).toContain('deploy SHA')
      expect(_meta.rules).toContain('ship on Fridays')
      expect(next).toBe('Back again')
      if (mode === 'supersede') {
        turnContext.compacted?.(
          SESSION,
          undefined,
          agentSessionInstructionsContext(rig.store.getRecord(SESSION)!)
        )
        const compacted = await send('After compaction')
        expect(compacted).toContain('deploy SHA')
        expect(compacted).toContain('ship on Fridays')
        return
      }
      write('New instructions', `${memory}\n- 2026-11-03 also check staging`)
      const edited = await send('After editing')
      expect(edited).toContain('New instructions')
      expect(edited).toContain('also check staging')
      expect(edited).not.toContain('ship on Fridays')
    } finally {
      await rig?.host.close(SESSION, 'evict')
      await router.closeAll()
      await rig?.dispose()
      agents.forEach((agent) => agent.close())
    }
  }
)
