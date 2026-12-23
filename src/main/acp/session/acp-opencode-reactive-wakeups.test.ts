import { spawn, type ChildProcess } from 'node:child_process'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const SESSION = 'ses_opencode_wakeup'
let cleanup = async () => {}

afterEach(async () => {
  vi.useRealTimers()
  await cleanup()
  cleanup = async () => {}
})

describe('OpenCode reactive wakeups', () => {
  it('opens, settles, notifies, and survives reopen history catch-up without phantom turns', async () => {
    const spec = acpLaunchSpecFor('opencode')!
    const agents: AcpScriptedAgent[] = []
    const warnings: unknown[] = []
    const completions: string[] = []
    let onLoad = () => {}
    let host: StructuredAgentSessionHost | undefined
    const warn = (message: string, details?: Record<string, unknown>) =>
      details?.scope === 'acp-history-catch-up' && warnings.push({ message, details })
    const launch = async (providerHandle?: unknown) => ({
      spec,
      command: spec.command,
      prefixArgs: [],
      args: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: [],
      fullAccess: false,
      resume: providerHandle
        ? {
            sessionId: SESSION,
            key: `acp:opencode:${SESSION}`,
            mayBeUnsaved: async () => false,
            lossKeys: []
          }
        : null
    })
    const adapter = new AcpStructuredSessionAdapter({
      spec,
      resolveLaunch: ({ identity }) => launch(identity.providerHandle),
      readLaunch: (identity) => launch(identity.providerHandle),
      dataDirectory: tmpdir(),
      readProcessStartTime: async () => 1,
      stopGraceMs: 1,
      logger: { warn, error: warn },
      connect: (input, options) => {
        const current = new AcpScriptedAgent()
        agents.push(current)
        current.on('initialize', (req) =>
          current.reply(req, { protocolVersion: 1, agentCapabilities: { loadSession: true } })
        )
        current.on('session/new', (req) => current.reply(req, { sessionId: SESSION }))
        current.on('session/load', (req) => {
          onLoad()
          current.reply(req, {})
        })
        return new FakeAcpChild(input, options, current)
      },
      onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
      onEvent: (event) => host?.handleAdapterEvent(event),
      onChildWorkEvidence: (sessionId, evidence, producer) =>
        host?.publishChildWorkEvidence(sessionId, evidence, producer)
    })
    const registry = new StructuredAgentRegistry([
      { definition: acpStructuredAgentDefinition(spec), adapter }
    ])
    const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
    const rig = await createQueuedMessageTestRig({
      attach: {
        provider: 'opencode',
        agent: 'opencode',
        providerHandle: undefined,
        accountHome: { kind: 'opencode', locator: { kind: 'unmanaged' } }
      },
      hostDeps: { agents: registry, adapter: router }
    })
    host = rig.host
    const unsubscribe = host.subscribeTurnCompletions({
      id: 'test-completions',
      emit: (e) => e.type === 'completion' && completions.push(e.completion.outcome)
    })
    cleanup = async () => {
      unsubscribe()
      await router.closeAll()
      await rig.dispose()
      agents.forEach((a) => a.close())
    }

    const agent = () => agents.at(-1)!
    const send = (body: Record<string, unknown>) =>
      agent().notify('session/update', { sessionId: SESSION, update: body })
    const chunk = (kind: 'agent' | 'user', messageId: string, text: string) =>
      send({ sessionUpdate: `${kind}_message_chunk`, messageId, content: { type: 'text', text } })
    const emitBgShell = (status: string) => {
      send({
        sessionUpdate: 'tool_call',
        toolCallId: 'call_bg_shell',
        title: 'shell',
        kind: 'execute',
        status,
        rawInput: { command: 'gh run watch', background: true }
      })
      send({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_bg_shell',
        status: 'completed',
        rawOutput: { metadata: { status: 'running', shellID: 'sh_1' } }
      })
    }
    const wakeup = (id: string, text: string, advanceMs: number) => {
      if (!advanceMs) {
        chunk('agent', id, text)
        return
      }
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        chunk('agent', id, text)
        vi.advanceTimersByTime(advanceMs)
      } finally {
        vi.useRealTimers()
      }
    }
    const sendPrompt = async (text: string, agentIndex = agents.length - 1) => {
      expect(await rig.send(text).result).toMatchObject({ ok: true })
      const frames = () =>
        (agents[agentIndex]?.frames ?? []).filter((f) => f.method === 'session/prompt')
      await vi.waitFor(() => expect(frames()).toHaveLength(1))
      return frames()[0]!
    }
    const items = async () => {
      const res = await host!.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(res.ok).toBe(true)
      return res.ok ? res.page.items : []
    }
    const turns = async () => (await items()).flatMap((i) => readAgentJournalTurn(i.body) ?? [])
    const backgroundTasks = async () =>
      (await items()).flatMap((i) =>
        i.body.kind === 'message' ? i.body.blocks.filter(isBackgroundTaskBlock) : []
      )

    const prompt1 = await sendPrompt('Watch the CI run in the background.', 0)
    emitBgShell('in_progress')
    chunk('agent', 'msg_initial', 'Watching CI in the background.')
    agent().reply(prompt1, { stopReason: 'end_turn' })
    await eventually(() => expect(completions).toEqual(['success']))
    await eventually(async () =>
      expect(await backgroundTasks()).toEqual([
        expect.objectContaining({
          taskId: 'sh_1',
          state: 'working',
          kind: 'command',
          label: 'gh run watch'
        })
      ])
    )
    // A running background shell keeps the live child open across an idle release attempt.
    await host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(agents).toHaveLength(1)
    expect(adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)

    for (const body of [
      { sessionUpdate: 'session_info_update' },
      { sessionUpdate: 'usage_update', used: 1000, size: 100000 },
      { sessionUpdate: 'available_commands_update', availableCommands: [] }
    ]) {
      send(body)
    }
    for (const status of ['running', 'completed']) {
      agent().notify('opencode/session/child_update', {
        rootSessionId: SESSION,
        childSessionId: 'ses_child_1',
        parentSessionId: SESSION,
        type: 'status',
        status
      })
    }
    await eventually(async () => expect(await turns()).toHaveLength(1))
    expect(completions).toHaveLength(1)

    wakeup('msg_shell_wakeup', 'CI passed on main.', 0)
    await eventually(async () =>
      expect(
        (await turns()).some((t) => t.turnId.includes('agent%3A') && t.state === 'running')
      ).toBe(true)
    )
    wakeup('msg_shell_wakeup', ' All checks green.', 20_000)
    await eventually(() => expect(completions).toEqual(['success', 'success']))
    await eventually(async () =>
      expect(await backgroundTasks()).toEqual([
        expect.objectContaining({
          taskId: 'sh_1',
          state: 'unverifiable',
          kind: 'command',
          label: 'gh run watch'
        })
      ])
    )

    wakeup('msg_auto_reply', 'scheduled-turn-test', 20_000)
    await eventually(() => expect(completions).toEqual(['success', 'success', 'success']))

    await host.releaseIdleSession(HOST_TEST_SESSION, true)
    onLoad = () => {
      chunk('user', 'msg_u1', 'Watch the CI run in the background.')
      emitBgShell('pending')
      for (const [kind, id, text] of [
        ['agent', 'msg_initial', 'Watching CI in the background.'],
        ['agent', 'msg_shell_wakeup', 'CI passed on main. All checks green.'],
        ['agent', 'msg_shell_wakeup_2', 'Offline background follow-up 2.'],
        ['user', 'msg_auto_1', 'Reply with scheduled-turn-test'],
        ['agent', 'msg_auto_reply', 'scheduled-turn-test'],
        ['agent', 'msg_auto_reply_2', 'Offline scheduled follow-up 2.'],
        ['user', 'msg_auto_2', 'Missed scheduled prompt'],
        ['agent', 'msg_auto_2_reply', 'Missed scheduled reply']
      ] as const) {
        chunk(kind, id, text)
      }
    }

    const prompt2 = await sendPrompt('Follow-up after reopen.', 1)
    agent().reply(prompt2, { stopReason: 'end_turn' })
    const messageTexts = async () =>
      (await items()).flatMap((i) =>
        i.body.kind === 'message'
          ? i.body.blocks.flatMap((b) => (b.type === 'text' ? [b.text] : []))
          : []
      )
    await eventually(async () => {
      const settled = await turns()
      expect(settled).toHaveLength(7)
      expect(settled.every((t) => t.state === 'completed')).toBe(true)
      const texts = await messageTexts()
      for (const text of [
        'Watching CI in the background.',
        'CI passed on main. All checks green.',
        'Offline background follow-up 2.',
        'scheduled-turn-test',
        'Offline scheduled follow-up 2.',
        'Missed scheduled prompt',
        'Missed scheduled reply'
      ]) {
        expect(texts.filter((t) => t === text)).toHaveLength(1)
      }
    })
    // Reopen catch-up must not fire spurious turn completion notifications.
    expect(completions).toEqual(['success', 'success', 'success', 'success'])

    // Second disconnect + another offline background reply on the same turn must still catch up idempotently.
    await host.releaseIdleSession(HOST_TEST_SESSION, true)
    onLoad = () => {
      chunk('user', 'msg_u1', 'Watch the CI run in the background.')
      emitBgShell('pending')
      for (const [kind, id, text] of [
        ['agent', 'msg_initial', 'Watching CI in the background.'],
        ['agent', 'msg_shell_wakeup', 'CI passed on main. All checks green.'],
        ['agent', 'msg_shell_wakeup_2', 'Offline background follow-up 2.'],
        ['agent', 'msg_shell_wakeup_3', 'Offline background follow-up 3.'],
        ['user', 'msg_auto_1', 'Reply with scheduled-turn-test'],
        ['agent', 'msg_auto_reply', 'scheduled-turn-test'],
        ['agent', 'msg_auto_reply_2', 'Offline scheduled follow-up 2.'],
        ['user', 'msg_auto_2', 'Missed scheduled prompt'],
        ['agent', 'msg_auto_2_reply', 'Missed scheduled reply'],
        ['user', 'msg_u2', 'Follow-up after reopen.']
      ] as const) {
        chunk(kind, id, text)
      }
    }

    const prompt3 = await sendPrompt('Third turn after second reopen.', 2)
    agent().reply(prompt3, { stopReason: 'end_turn' })
    await eventually(async () => {
      const settled = await turns()
      expect(settled).toHaveLength(9)
      expect(settled.every((t) => t.state === 'completed')).toBe(true)
      const texts = await messageTexts()
      for (const text of [
        'CI passed on main. All checks green.',
        'Offline background follow-up 2.',
        'Offline background follow-up 3.',
        'scheduled-turn-test',
        'Offline scheduled follow-up 2.',
        'Missed scheduled prompt',
        'Missed scheduled reply'
      ]) {
        expect(texts.filter((t) => t === text)).toHaveLength(1)
      }
    })
    expect(warnings).toEqual([])
    // Reopen history catch-up must keep sh_1 settled rather than duplicating or relighting it.
    expect(await backgroundTasks()).toEqual([
      expect.objectContaining({
        taskId: 'sh_1',
        state: 'unverifiable',
        label: 'gh run watch'
      })
    ])

    // Spontaneous process exit settles any in-flight background shell durably in the journal.
    const prompt4 = await sendPrompt('Start another background watch.', 2)
    send({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_bg_exit',
      title: 'shell',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'sleep 120', background: true }
    })
    send({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_bg_exit',
      status: 'completed',
      rawOutput: { metadata: { status: 'running', shellID: 'sh_exit' } }
    })
    agent().reply(prompt4, { stopReason: 'end_turn' })
    await eventually(async () =>
      expect(await backgroundTasks()).toContainEqual(
        expect.objectContaining({ taskId: 'sh_exit', state: 'working', label: 'sleep 120' })
      )
    )
    agent().close()
    await eventually(async () =>
      expect(await backgroundTasks()).toContainEqual(
        expect.objectContaining({ taskId: 'sh_exit', state: 'unverifiable', label: 'sleep 120' })
      )
    )
  })

  it('evicts idle OpenCode sessions despite passive command refreshes and expires stale wakePinned/synthetic holds', async () => {
    const spec = acpLaunchSpecFor('opencode')!
    const agents: AcpScriptedAgent[] = []
    let host: StructuredAgentSessionHost | undefined
    let nowMs = 1_800_000_000_000
    let idleStopMs: number | null = 30 * 60_000
    let lastSweepAt = 0
    const completions: string[] = []
    const launch = async (providerHandle?: unknown) => ({
      spec,
      command: spec.command,
      prefixArgs: [],
      args: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: [],
      fullAccess: false,
      resume: providerHandle
        ? {
            sessionId: SESSION,
            key: `acp:opencode:${SESSION}`,
            mayBeUnsaved: async () => false,
            lossKeys: []
          }
        : null
    })
    const adapter = new AcpStructuredSessionAdapter({
      spec,
      now: () => nowMs,
      resolveLaunch: ({ identity }) => launch(identity.providerHandle),
      readLaunch: (identity) => launch(identity.providerHandle),
      dataDirectory: tmpdir(),
      readProcessStartTime: async () => 1,
      stopGraceMs: 1,
      connect: (input, options) => {
        const current = new AcpScriptedAgent()
        agents.push(current)
        current.on('initialize', (req) =>
          current.reply(req, { protocolVersion: 1, agentCapabilities: { loadSession: true } })
        )
        current.on('session/new', (req) => current.reply(req, { sessionId: SESSION }))
        current.on('session/load', (req) => current.reply(req, {}))
        return new FakeAcpChild(input, options, current)
      },
      onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
      onEvent: (event) => host?.handleAdapterEvent(event),
      onChildWorkEvidence: (sessionId, evidence, producer) =>
        host?.publishChildWorkEvidence(sessionId, evidence, producer)
    })
    const registry = new StructuredAgentRegistry([
      { definition: acpStructuredAgentDefinition(spec), adapter }
    ])
    const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
    const rig = await createQueuedMessageTestRig({
      now: () => nowMs,
      idleSweep: {
        intervalMs: 10,
        idleMs: () => idleStopMs,
        onTick: (at) => {
          lastSweepAt = at
        }
      },
      attach: {
        provider: 'opencode',
        agent: 'opencode',
        providerHandle: undefined,
        accountHome: { kind: 'opencode', locator: { kind: 'unmanaged' } }
      },
      hostDeps: { agents: registry, adapter: router }
    })
    host = rig.host
    const seenCommandDescriptions: string[] = []
    const unsubscribeView = await host.subscribe({
      id: 'test-evict-view',
      sessionId: HOST_TEST_SESSION,
      emit: (frame) => {
        const commands = 'commands' in frame ? frame.commands : undefined
        for (const command of commands ?? []) {
          if (command.description) {
            seenCommandDescriptions.push(command.description)
          }
        }
      }
    })
    const unsubscribe = host.subscribeTurnCompletions({
      id: 'test-evict-completions',
      emit: (e) => e.type === 'completion' && completions.push(e.completion.outcome)
    })
    cleanup = async () => {
      unsubscribeView()
      unsubscribe()
      await router.closeAll()
      await rig.dispose()
      agents.forEach((a) => a.close())
    }
    const agent = () => agents.at(-1)!
    const sendUpdate = (update: Record<string, unknown>) =>
      agent().notify('session/update', { sessionId: SESSION, update })
    const promptFor = async (text: string, agentIndex: number) => {
      const frames = () =>
        (agents[agentIndex]?.frames ?? []).filter((f) => f.method === 'session/prompt')
      const before = frames().length
      expect(await rig.send(text).result).toMatchObject({ ok: true })
      await vi.waitFor(() => expect(frames()).toHaveLength(before + 1))
      return frames().at(-1)!
    }

    // 1. Passive available_commands_update must not reset lastActivityAt or block idle eviction.
    const p1 = await promptFor('Quick question.', 0)
    sendUpdate({
      sessionUpdate: 'agent_message_chunk',
      messageId: 'm1',
      content: { type: 'text', text: 'Done.' }
    })
    agent().reply(p1, { stopReason: 'end_turn' })
    await eventually(() => expect(completions).toHaveLength(1))

    for (const [index, stepMin] of [10, 10, 5].entries()) {
      nowMs += stepMin * 60_000
      const description = `v${index}`
      sendUpdate({
        sessionUpdate: 'available_commands_update',
        availableCommands: [{ name: 'help', description }]
      })
      await eventually(() => expect(seenCommandDescriptions).toContain(description))
    }
    nowMs += 10 * 60_000
    await eventually(() => expect(adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(false))

    // 2. A wakePinned shell holds while fresh (5m) and expires past its 60m bounded hold.
    const p2 = await promptFor('Start silent shell.', 1)
    sendUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_silent_bg',
      title: 'shell',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'gh run watch', background: true }
    })
    sendUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_silent_bg',
      status: 'completed',
      rawOutput: { metadata: { status: 'running', shellID: 'sh_silent' } }
    })
    agent().reply(p2, { stopReason: 'end_turn' })
    await eventually(() => expect(completions).toHaveLength(2))

    nowMs += 5 * 60_000
    await host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)

    nowMs += 60 * 60_000
    await eventually(() =>
      expect(adapter.relayOpenWork(HOST_TEST_SESSION)).toEqual({ task: [], subagent: [] })
    )
    // The adapter drops the hold before this sweep's journal writes renew idle activity.
    lastSweepAt = 0
    await eventually(() => expect(lastSweepAt).toBeGreaterThanOrEqual(nowMs))
    nowMs += 35 * 60_000
    await eventually(() => expect(adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(false))

    // 3. A hidden synthetic background task holds while fresh (5m) and expires past 60m.
    const p3 = await promptFor('Leave tool running.', 2)
    sendUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_hidden_bg',
      title: 'shell',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'sleep 999' }
    })
    agent().reply(p3, { stopReason: 'end_turn' })
    await eventually(() => expect(completions).toHaveLength(3))

    nowMs += 5 * 60_000
    await host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)

    nowMs += 65 * 60_000
    await eventually(() => expect(adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(false))

    // 4. Under Never idle-stop (idleMs = null) and when a wake-pinned shell has no child-work handle,
    // stale holds still settle durably once elapsed while fresh holds stay live and the agent stays up.
    const backgroundTasks = async () => {
      const res = await host!.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(res.ok).toBe(true)
      return (res.ok ? res.page.items : []).flatMap((i) =>
        i.body.kind === 'message' ? i.body.blocks.filter(isBackgroundTaskBlock) : []
      )
    }
    idleStopMs = null
    const p4 = await promptFor('Start background shell under Never.', 3)
    sendUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_never_bg',
      title: 'shell',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'npm run dev', background: true }
    })
    sendUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_never_bg',
      status: 'completed',
      rawOutput: { metadata: { status: 'running', shellID: 'sh_never' } }
    })
    agent().reply(p4, { stopReason: 'end_turn' })
    await eventually(() => expect(completions).toHaveLength(4))

    nowMs += 5 * 60_000
    await eventually(() => expect(lastSweepAt).toBeGreaterThanOrEqual(nowMs))
    expect(await backgroundTasks()).toContainEqual(
      expect.objectContaining({ taskId: 'sh_never', state: 'working' })
    )
    expect(adapter.relayOpenWork(HOST_TEST_SESSION)).toEqual({
      task: [],
      'wake-task': [['sh_never']],
      subagent: []
    })

    nowMs += 60 * 60_000
    await eventually(async () => {
      expect(adapter.relayOpenWork(HOST_TEST_SESSION)).toEqual({ task: [], subagent: [] })
      expect(await backgroundTasks()).toContainEqual(
        expect.objectContaining({ taskId: 'sh_never', state: 'unverifiable' })
      )
    })
    expect(adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)

    // Oversized shellID omits live child-work handles (childWorkOpen === false), yet still expires.
    const oversizedShellId = `sh_${'x'.repeat(260)}`
    const p5 = await promptFor('Start shell with oversized id.', 3)
    sendUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'call_oversized_bg',
      title: 'shell',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'sleep 30', background: true }
    })
    sendUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call_oversized_bg',
      status: 'completed',
      rawOutput: { metadata: { status: 'running', shellID: oversizedShellId } }
    })
    agent().reply(p5, { stopReason: 'end_turn' })
    await eventually(() => expect(completions).toHaveLength(5))
    expect(host.collaboratorsForTests().clientDelivery.childWorkOpen(HOST_TEST_SESSION)).toBe(false)
    expect(adapter.relayOpenWork(HOST_TEST_SESSION)).toEqual({
      task: [],
      'wake-task': [[oversizedShellId]],
      subagent: []
    })

    nowMs += 65 * 60_000
    await eventually(async () => {
      expect(adapter.relayOpenWork(HOST_TEST_SESSION)).toEqual({ task: [], subagent: [] })
      expect(await backgroundTasks()).toContainEqual(
        expect.objectContaining({ taskId: oversizedShellId, state: 'unverifiable' })
      )
    })
    expect(adapter.hasOwnedAcquisition(HOST_TEST_SESSION)).toBe(true)

    // 5. Real local child processes settle at turn end once exited (same turn and later turn)
    // while still-running local children stay working across end_turn.
    const spawnHold = (): ChildProcess =>
      spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' })
    const stopAndWait = (child: ChildProcess) =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve()
          return
        }
        child.once('exit', () => resolve())
        child.kill()
      })
    const shortChild = spawnHold()
    const longChild = spawnHold()
    try {
      expect(shortChild.pid).toBeGreaterThan(0)
      expect(longChild.pid).toBeGreaterThan(0)

      const p6 = await promptFor('Run two real background shells.', 3)
      sendUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'call_real_short',
        title: 'shell',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'short-job', background: true }
      })
      sendUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_real_short',
        status: 'completed',
        rawOutput: {
          metadata: { status: 'running', shellID: 'sh_real_short', pid: shortChild.pid }
        }
      })
      sendUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'call_real_long',
        title: 'shell',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'dev-server', background: true }
      })
      sendUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_real_long',
        status: 'completed',
        rawOutput: { metadata: { status: 'running', shellID: 'sh_real_long', pid: longChild.pid } }
      })
      await eventually(async () => {
        const tasks = await backgroundTasks()
        expect(tasks).toContainEqual(
          expect.objectContaining({ taskId: 'sh_real_short', state: 'working' })
        )
        expect(tasks).toContainEqual(
          expect.objectContaining({ taskId: 'sh_real_long', state: 'working' })
        )
      })

      await stopAndWait(shortChild)
      agent().reply(p6, { stopReason: 'end_turn' })
      await eventually(() => expect(completions).toHaveLength(6))

      await eventually(async () => {
        const tasks = await backgroundTasks()
        expect(tasks).toContainEqual(
          expect.objectContaining({ taskId: 'sh_real_short', state: 'unverifiable' })
        )
        expect(tasks).toContainEqual(
          expect.objectContaining({ taskId: 'sh_real_long', state: 'working' })
        )
      })
      expect(adapter.relayOpenWork(HOST_TEST_SESSION)).toEqual({
        task: [],
        'wake-task': [['sh_real_long']],
        subagent: []
      })

      const p7 = await promptFor('Second turn while dev-server stops.', 3)
      await stopAndWait(longChild)
      agent().reply(p7, { stopReason: 'end_turn' })
      await eventually(() => expect(completions).toHaveLength(7))

      await eventually(async () => {
        expect(await backgroundTasks()).toContainEqual(
          expect.objectContaining({ taskId: 'sh_real_long', state: 'unverifiable' })
        )
      })
      expect(adapter.relayOpenWork(HOST_TEST_SESSION)).toEqual({ task: [], subagent: [] })
      expect(host.collaboratorsForTests().clientDelivery.childWorkOpen(HOST_TEST_SESSION)).toBe(
        false
      )
    } finally {
      await Promise.all([stopAndWait(shortChild), stopAndWait(longChild)])
    }
  })
})
