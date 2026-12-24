import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('expo-notifications', () => ({}))
vi.mock('../host-credentials/pairing-keychain', () => ({}))

import type { WatchHost, WatchSnapshot } from './watch-contract'
import {
  createWatchGatewayController,
  watchSendOutcomeFromHost,
  type WatchGatewayHandlers,
  type WatchSendOutcome
} from './watch-gateway'
import { startWatchGateway } from './watch-gateway-live'
import type { WatchSnapshotChat, WatchSnapshotTerminal } from './watch-snapshot'

function chat(): WatchSnapshotChat {
  return {
    hostId: 'host-1',
    sessionId: 'session-1',
    workspaceId: 'wt-1',
    workspaceName: 'orca',
    agent: 'claude',
    projectedStatus: 'working',
    updatedAt: 5
  }
}

function terminal(): WatchSnapshotTerminal {
  return {
    hostId: 'host-1',
    paneKey: 'pane-1',
    terminalHandle: 'term_1',
    workspaceId: 'wt-1',
    workspaceName: 'orca',
    agent: 'codex',
    state: 'working',
    updatedAt: 4
  }
}

function harness(
  initialConnection: WatchHost['connection'] = 'connected',
  readHistory?: WatchGatewayHandlers['readHistory']
) {
  let now = 10_000
  const hosts: WatchHost[] = [{ hostId: 'host-1', name: 'Studio', connection: initialConnection }]
  const chats = [chat()]
  const terminals = [terminal()]
  const pushes: unknown[] = []
  const respondIds: string[] = []
  const chatSends: string[] = []
  const terminalSends: string[] = []
  let terminalDetail = ''
  const opened: string[] = []
  let respondResult:
    | { ok: true }
    | { ok: false; reason: 'stale' | 'not_found' | 'rejected' | 'unavailable' } = { ok: true }
  let respondImpl: WatchGatewayHandlers['respond'] = async (_hostId, input) => {
    respondIds.push(input.clientOperationId)
    return respondResult
  }
  let chatOutcome: WatchSendOutcome = 'accepted'
  let terminalOutcome: WatchSendOutcome = 'accepted'
  let scheduled: (() => void) | null = null
  const controller = createWatchGatewayController({
    now: () => now,
    hosts: () => hosts,
    readHistory,
    sources: () => ({ chats, terminals, prompts: [], feed: [] }),
    schedule(_delay, run) {
      scheduled = run
      return () => {
        scheduled = null
      }
    },
    push(snapshot) {
      pushes.push(snapshot)
    },
    respond: (hostId, input) => respondImpl(hostId, input),
    async sendChat(_target, _text, clientOperationId) {
      chatSends.push(clientOperationId)
      return chatOutcome === 'rejected'
        ? { outcome: chatOutcome, detail: 'host refused the envelope' }
        : { outcome: chatOutcome }
    },
    async sendTerminal(_hostId, target) {
      terminalSends.push(target.paneKey)
      terminalDetail = target.workspaceId ?? ''
      return { outcome: terminalOutcome }
    },
    openSession(target) {
      opened.push(`${target.kind}:${target.id}:${target.workspaceId ?? ''}`)
    }
  })
  return {
    controller,
    hosts,
    chats,
    pushes,
    respondIds,
    chatSends,
    terminalSends,
    terminalTarget() {
      return terminalDetail
    },
    terminals,
    opened,
    setNow(value: number) {
      now = value
    },
    setRespond(result: typeof respondResult) {
      respondResult = result
    },
    setRespondImpl(impl: WatchGatewayHandlers['respond']) {
      respondImpl = impl
    },
    setChatOutcome(outcome: WatchSendOutcome) {
      chatOutcome = outcome
    },
    setTerminalOutcome(outcome: WatchSendOutcome) {
      terminalOutcome = outcome
    },
    runScheduled() {
      const run = scheduled
      scheduled = null
      run?.()
    }
  }
}

describe('watch command routing', () => {
  it('refreshes, responds, sends, and opens on the phone', async () => {
    const gate = harness()
    const refreshed = await gate.controller.handleCommand({
      v: 1,
      id: 'refresh-1',
      type: 'refresh'
    })
    expect(refreshed.ok).toBe(true)
    if (refreshed.ok) {
      expect(refreshed.snapshot?.sessions.map((session) => session.key)).toEqual([
        'host-1|chat|session-1',
        'host-1|term|pane-1'
      ])
    }

    const responded = await gate.controller.handleCommand({
      v: 1,
      id: 'respond-1',
      type: 'respond',
      hostId: 'host-1',
      promptId: 'prompt-1',
      optionId: 'yes'
    })
    expect(responded).toMatchObject({ ok: true, id: 'respond-1' })
    expect(gate.respondIds).toEqual(['respond-1'])

    const sent = await gate.controller.handleCommand({
      v: 1,
      id: 'send-1',
      type: 'send',
      sessionKey: 'host-1|chat|session-1',
      text: 'ship it'
    })
    expect(sent.ok).toBe(true)
    expect(gate.chatSends).toEqual(['send-1'])

    const written = await gate.controller.handleCommand({
      v: 1,
      id: 'send-2',
      type: 'send',
      sessionKey: 'host-1|term|pane-1',
      text: 'ls'
    })
    expect(written.ok).toBe(true)
    expect(gate.terminalSends).toEqual(['pane-1'])
    expect(gate.terminalTarget()).toBe('wt-1')

    await gate.controller.handleCommand({
      v: 1,
      id: 'open-1',
      type: 'openOnPhone',
      sessionKey: 'host-1|term|pane-1'
    })
    expect(gate.opened).toEqual(['term:pane-1:wt-1'])
  })

  it('returns a cached reply for a repeated id and runs a phone_unavailable retry again', async () => {
    const gate = harness()
    await gate.controller.handleCommand({
      v: 1,
      id: 'respond-1',
      type: 'respond',
      hostId: 'host-1',
      promptId: 'prompt-1',
      optionId: 'yes'
    })
    gate.setRespond({ ok: false, reason: 'stale' })
    const repeat = await gate.controller.handleCommand({
      v: 1,
      id: 'respond-1',
      type: 'respond',
      hostId: 'host-1',
      promptId: 'prompt-1',
      optionId: 'yes'
    })
    expect(repeat).toMatchObject({ ok: true, id: 'respond-1' })
    expect(gate.respondIds).toEqual(['respond-1'])

    gate.hosts[0] = { hostId: 'host-1', name: 'Studio', connection: 'connecting' }
    const waking = await gate.controller.handleCommand({
      v: 1,
      id: 'respond-2',
      type: 'respond',
      hostId: 'host-1',
      promptId: 'prompt-1',
      optionId: 'yes'
    })
    expect(waking).toEqual({ v: 1, id: 'respond-2', ok: false, reason: 'phone_unavailable' })
    gate.hosts[0] = { hostId: 'host-1', name: 'Studio', connection: 'connected' }
    gate.setRespond({ ok: true })
    const retried = await gate.controller.handleCommand({
      v: 1,
      id: 'respond-2',
      type: 'respond',
      hostId: 'host-1',
      promptId: 'prompt-1',
      optionId: 'yes'
    })
    expect(retried.ok).toBe(true)
    expect(gate.respondIds).toEqual(['respond-1', 'respond-2'])
  })

  it('joins an in-flight command and forgets a thrown attempt', async () => {
    const gate = harness()
    let calls = 0
    let release: (value: { ok: true }) => void = () => {}
    const pending = new Promise<{ ok: true }>((resolve) => {
      release = resolve
    })
    gate.setRespondImpl(() => {
      calls += 1
      return pending
    })
    const first = gate.controller.handleCommand({
      v: 1,
      id: 'respond-3',
      type: 'respond',
      hostId: 'host-1',
      promptId: 'prompt-1',
      optionId: 'yes'
    })
    const second = gate.controller.handleCommand({
      v: 1,
      id: 'respond-3',
      type: 'respond',
      hostId: 'host-1',
      promptId: 'prompt-1',
      optionId: 'yes'
    })
    release({ ok: true })
    expect(await first).toMatchObject({ ok: true })
    expect(await second).toMatchObject({ ok: true })
    expect(calls).toBe(1)

    gate.setRespondImpl(() => Promise.reject(new Error('socket dropped')))
    await expect(
      gate.controller.handleCommand({
        v: 1,
        id: 'respond-4',
        type: 'respond',
        hostId: 'host-1',
        promptId: 'prompt-1',
        optionId: 'yes'
      })
    ).rejects.toThrow('socket dropped')
    gate.setRespondImpl(async () => ({ ok: true }))
    expect(
      await gate.controller.handleCommand({
        v: 1,
        id: 'respond-4',
        type: 'respond',
        hostId: 'host-1',
        promptId: 'prompt-1',
        optionId: 'yes'
      })
    ).toMatchObject({ ok: true })
  })

  it('drops a cached reply after five minutes', async () => {
    const gate = harness()
    await gate.controller.handleCommand({
      v: 1,
      id: 'respond-5',
      type: 'respond',
      hostId: 'host-1',
      promptId: 'prompt-1',
      optionId: 'yes'
    })
    gate.setNow(10_000 + 5 * 60 * 1000 - 1)
    await gate.controller.handleCommand({
      v: 1,
      id: 'respond-5',
      type: 'respond',
      hostId: 'host-1',
      promptId: 'prompt-1',
      optionId: 'yes'
    })
    expect(gate.respondIds).toHaveLength(1)
    gate.setNow(10_000 + 5 * 60 * 1000)
    await gate.controller.handleCommand({
      v: 1,
      id: 'respond-5',
      type: 'respond',
      hostId: 'host-1',
      promptId: 'prompt-1',
      optionId: 'yes'
    })
    expect(gate.respondIds).toHaveLength(2)
  })

  it('rejects an unknown session and an invalid command without sending', async () => {
    const gate = harness()
    expect(
      await gate.controller.handleCommand({
        v: 1,
        id: 'missing',
        type: 'send',
        sessionKey: 'host-1|chat|missing',
        text: 'hi'
      })
    ).toEqual({
      v: 1,
      id: 'missing',
      ok: false,
      reason: 'not_found',
      detail: 'This conversation is no longer available on the host.'
    })
    expect(await gate.controller.handleCommand({ v: 1, id: 'bad', type: 'frob' })).toEqual({
      v: 1,
      id: 'bad',
      ok: false,
      reason: 'invalid'
    })
    expect(gate.chatSends).toEqual([])
    expect(gate.terminalSends).toEqual([])

    gate.terminals[0] = { ...gate.terminals[0], terminalHandle: undefined }
    expect(
      await gate.controller.handleCommand({
        v: 1,
        id: 'pane-only',
        type: 'send',
        sessionKey: 'host-1|term|pane-1',
        text: 'Continue'
      })
    ).toMatchObject({ ok: true })
    expect(gate.terminalSends).toEqual(['pane-1'])
    gate.setTerminalOutcome('unavailable')
    expect(
      await gate.controller.handleCommand({
        v: 1,
        id: 'pane-miss',
        type: 'send',
        sessionKey: 'host-1|term|pane-1',
        text: 'Continue'
      })
    ).toEqual({ v: 1, id: 'pane-miss', ok: false, reason: 'unavailable' })

    gate.setChatOutcome('no-fence')
    expect(
      await gate.controller.handleCommand({
        v: 1,
        id: 'nofence',
        type: 'send',
        sessionKey: 'host-1|chat|session-1',
        text: 'Continue'
      })
    ).toEqual({ v: 1, id: 'nofence', ok: false, reason: 'unavailable' })
    gate.setChatOutcome('rejected')
    expect(
      await gate.controller.handleCommand({
        v: 1,
        id: 'refused',
        type: 'send',
        sessionKey: 'host-1|chat|session-1',
        text: 'Continue'
      })
    ).toEqual({
      v: 1,
      id: 'refused',
      ok: false,
      reason: 'rejected',
      detail: 'host refused the envelope'
    })
    gate.setChatOutcome('queued')
    expect(
      (
        await gate.controller.handleCommand({
          v: 1,
          id: 'queued',
          type: 'send',
          sessionKey: 'host-1|chat|session-1',
          text: 'Continue'
        })
      ).ok
    ).toBe(true)
    expect(watchSendOutcomeFromHost('accepted')).toBe('accepted')
    expect(watchSendOutcomeFromHost('queued')).toBe('queued')
  })

  it('returns an unconfirmed write for a repeated terminal command without sending again', async () => {
    const gate = harness()
    gate.setTerminalOutcome('unknown')
    const command = {
      v: 1,
      id: 'ambiguous',
      type: 'send',
      sessionKey: 'host-1|term|pane-1',
      text: 'Continue'
    }
    const reply = { v: 1, id: 'ambiguous', ok: false, reason: 'unknown' }
    expect(await gate.controller.handleCommand(command)).toEqual(reply)
    gate.setTerminalOutcome('accepted')
    expect(await gate.controller.handleCommand(command)).toEqual(reply)
    expect(gate.terminalSends).toEqual(['pane-1'])
  })

  it('pushes immediately when needs-input changes and otherwise waits two seconds', () => {
    const gate = harness()
    gate.controller.publish()
    gate.controller.publish()
    expect(gate.pushes).toHaveLength(1)
    gate.setNow(11_000)
    gate.controller.publish()
    expect(gate.pushes).toHaveLength(1)
    gate.setNow(12_000)
    gate.runScheduled()
    expect(gate.pushes).toHaveLength(2)
    gate.chats[0] = { ...gate.chats[0], projectedStatus: 'attention' }
    gate.controller.publish()
    expect(gate.pushes).toHaveLength(3)
  })

  it('scopes history pages to a live paired target and omits the application snapshot', async () => {
    const gate = harness('connected', async (target, before) =>
      target.hostId === 'host-1' &&
      target.kind === 'chat' &&
      target.id === 'session-1' &&
      before === 'older-page'
        ? { messages: [{ id: 'first', role: 'agent', text: 'Ready', at: 4 }] }
        : null
    )
    const command = {
      v: 1,
      id: 'read',
      type: 'history',
      sessionKey: 'host-1|chat|session-1',
      before: 'older-page'
    }
    expect(await gate.controller.handleCommand(command)).toEqual({
      v: 1,
      id: 'read',
      ok: true,
      history: { messages: [{ id: 'first', role: 'agent', text: 'Ready', at: 4 }] }
    })
    expect(
      await gate.controller.handleCommand({
        ...command,
        id: 'other',
        sessionKey: 'host-2|chat|session-1'
      })
    ).toEqual({ v: 1, id: 'other', ok: false, reason: 'not_found' })
  })

  it('publishes offline paired hosts even when no RPC client is open', () => {
    const pushed: WatchSnapshot[] = []
    const gateway = startWatchGateway({
      now: () => 50_000,
      push: (snapshot) => pushed.push(snapshot),
      sendReply: () => {},
      subscribeCommands: () => () => {},
      openSession: () => {}
    })
    try {
      gateway.setHosts([{ hostId: 'host-1', name: 'MacBook', connection: 'offline' }])
      expect(pushed).toHaveLength(1)
      expect(pushed[0]?.hosts).toEqual([
        { hostId: 'host-1', name: 'MacBook', connection: 'offline' }
      ])
      expect(pushed[0]?.sessions).toEqual([])
    } finally {
      gateway.stop()
    }
  })

  it('degrades a host stuck in connecting to offline after the timeout without spamming', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    try {
      const pushed: WatchSnapshot[] = []
      const gateway = startWatchGateway({
        now: () => Date.now(),
        connectingTimeoutMs: 45_000,
        push: (snapshot) => pushed.push(snapshot),
        sendReply: () => {},
        subscribeCommands: () => () => {},
        openSession: () => {}
      })
      try {
        gateway.setHosts([{ hostId: 'host-1', name: 'MacBook', connection: 'connecting' }])
        expect(pushed).toHaveLength(1)
        expect(pushed[0]?.hosts[0]?.connection).toBe('connecting')

        // Repeating setHosts while still connecting must not reset the timeout.
        vi.advanceTimersByTime(30_000)
        gateway.setHosts([{ hostId: 'host-1', name: 'MacBook', connection: 'connecting' }])
        expect(pushed.at(-1)?.hosts[0]?.connection).toBe('connecting')

        vi.advanceTimersByTime(15_000)
        expect(pushed.at(-1)?.hosts[0]?.connection).toBe('offline')

        const countAfterOffline = pushed.length
        vi.advanceTimersByTime(60_000)
        expect(pushed).toHaveLength(countAfterOffline)

        // Reconnecting clears the stale-connecting latch.
        gateway.setHosts([{ hostId: 'host-1', name: 'MacBook', connection: 'connected' }])
        expect(pushed.at(-1)?.hosts[0]?.connection).toBe('connected')
      } finally {
        gateway.stop()
      }
    } finally {
      vi.useRealTimers()
    }
  })
})
