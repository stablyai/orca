import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { retainHookRootContext } from '#shared/agent-hook-listener/pane-provider-session'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { AgentHookServer } from '../agent-hook-server'
import { buildBody, ingestProgramStatusOsc, PANE, postHookEvent } from './server.test-fixtures'

it('a child without a session keeps the root launch with the root ID', () => {
  const root: AgentHookEventPayload = {
    paneKey: PANE,
    connectionId: null,
    payload: { agentType: 'copilot', state: 'working', prompt: 'p' },
    providerSession: { key: 'session_id', id: 'old' },
    launchToken: 'A'
  }
  const child = { ...root, providerSession: undefined, toolAgentId: 'tool', launchToken: 'B' }
  const retained = retainHookRootContext(child, root, true, true, undefined)
  expect(retained.providerSession).toEqual(root.providerSession)
  expect(retained.launchToken).toBe('A')

  const proc = { pid: 6001, platform: 'darwin' as const, startTime: 't' }
  const agy: AgentHookEventPayload = {
    ...root,
    payload: { agentType: 'antigravity', state: 'working', prompt: '' },
    agentPresence: { agent: 'antigravity', process: proc }
  }
  const next = { ...agy, providerSession: undefined }
  const retain = (ev: AgentHookEventPayload, prev: AgentHookEventPayload, sid?: string) =>
    retainHookRootContext(ev, prev, true, true, undefined, sid).providerSession
  const endedPrev = { ...agy, agentPresence: { ...agy.agentPresence!, ended: true as const } }
  const otherProc = {
    ...next,
    agentPresence: { agent: 'antigravity' as const, process: { ...proc, pid: 6002 } }
  }
  expect(retain(next, endedPrev)).toBeUndefined()
  expect(retain(next, endedPrev, 'old')?.id).toBe('old')
  expect(retain(next, agy, 'new')).toBeUndefined()
  expect(retain(otherProc, agy)).toBeUndefined()
  expect(retain(next, agy, 'old')?.id).toBe('old')
})

it('a remote Pi model change cannot relabel the current conversation with a different launch', () => {
  const server = new AgentHookServer()
  const post = {
    paneKey: PANE,
    worktreeId: 'wt',
    source: 'pi',
    payload: { agentType: 'pi', state: 'working', prompt: 'p' }
  }
  try {
    server.ingestRemote(
      {
        ...post,
        launchToken: 'A',
        providerSession: { key: 'session_id', id: 'old', transcriptPath: '/logs/a.jsonl' }
      },
      'ssh'
    )
    server.ingestRemote(
      {
        ...post,
        launchToken: 'B',
        hookEventName: 'model_select',
        restatesClientRow: true,
        payload: { ...post.payload, model: 'sonnet' }
      },
      'ssh'
    )
    expect(server.getStatusSnapshot()[0]).toMatchObject({
      model: 'sonnet',
      providerSession: { id: 'old' },
      launchToken: 'A'
    })
  } finally {
    server.stop()
  }
})

it.each([null, 'ssh', 'wsl:Ubuntu'])(
  'keeps the first launch token after restart without reviving authority and blocks old stop/replay (%s)',
  async (connectionId) => {
    const server = new AgentHookServer()
    const oldId = '11111111-1111-4111-8111-111111111111'
    const newId = 'aaaaaaaa-1111-4111-8111-111111111111'
    const sendLive = async (
      hookEventName: string,
      launchToken: string,
      sessionId: string,
      state: 'working' | 'done',
      prompt: string
    ) => {
      if (connectionId) {
        server.ingestRemote(
          {
            paneKey: PANE,
            worktreeId: 'wt-1',
            source: 'claude',
            hookEventName,
            launchToken,
            providerSession: { key: 'session_id', id: sessionId },
            payload: { agentType: 'claude', state, prompt }
          },
          connectionId
        )
        return
      }
      await postHookEvent(
        server,
        buildBody(
          {
            hook_event_name: hookEventName,
            session_id: sessionId,
            ...(state === 'done' ? { last_assistant_message: prompt } : { prompt })
          },
          { launchToken }
        )
      )
    }
    const sendOldReplay = () => {
      server.ingestRemote(
        {
          paneKey: PANE,
          worktreeId: 'wt-1',
          source: 'claude',
          hookEventName: 'UserPromptSubmit',
          launchToken: 'A',
          isReplay: true,
          providerSession: { key: 'session_id', id: oldId },
          payload: { agentType: 'claude', state: 'working', prompt: 'stale replay' }
        },
        connectionId
      )
    }
    try {
      if (!connectionId) {
        await server.start({ env: 'production' })
      }
      await sendLive('UserPromptSubmit', 'A', oldId, 'working', 'old')
      server.retirePaneAuthority(PANE)

      await sendLive('Stop', 'A', oldId, 'done', 'late stop')
      sendOldReplay()
      expect(server.getStatusSnapshot()).toEqual([])

      await sendLive('UserPromptSubmit', 'B', newId, 'working', 'first')
      const expectedRow = expect.objectContaining({
        paneKey: PANE,
        state: 'working',
        prompt: 'first',
        providerSession: { key: 'session_id', id: newId },
        launchToken: 'B'
      })
      expect(server.getStatusSnapshot()).toEqual([expectedRow])
      expect(
        server.attestCompatibilityAuthority({
          paneKey: PANE,
          connectionId,
          terminalProvenance: 'current_runtime',
          launchTokenHash: createHash('sha256').update('B').digest('hex')
        })
      ).toBeNull()
      expect(
        server.attestCompatibilityAuthority({
          paneKey: PANE,
          connectionId,
          terminalProvenance: 'current_runtime',
          launchTokenHash: createHash('sha256').update('A').digest('hex')
        })
      ).toBeNull()

      await sendLive('Stop', 'A', oldId, 'done', 'late stop after B')
      sendOldReplay()
      expect(server.getStatusSnapshot()).toEqual([expectedRow])
    } finally {
      server.stop()
    }
  }
)

it('clears OSC facet, held Stop, restart fence, model wait and exit on aliased PTY teardown while keeping surviving state', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
  const server = new AgentHookServer()
  const post = (payload: Record<string, unknown>, overrides?: Parameters<typeof buildBody>[1]) =>
    postHookEvent(server, buildBody(payload, overrides))
  const facet = (message: string) =>
    server.ingestProgramStatusFacet({
      paneKey: PANE,
      facet: { state: 'error', message, observedAt: Date.now() }
    })
  const row = () => server.getStatusSnapshotForPane(PANE)[0]
  let stallCleared = 0
  const clears: unknown[] = []
  try {
    await server.start({ env: 'production' })
    server.subscribePaneStatusClear((clear) => clears.push(clear))
    server.setTerminalPaneLifecycle({
      ownsProcess: () => false,
      isStopping: () => false,
      isReversibleStop: () => false,
      isPlaced: () => true,
      modelWaitElapsed: async (_k, w) => {
        w.onCleared?.(() => (stallCleared += 1))
        return true
      }
    })
    server.retirePaneAuthority(PANE)
    await post({ hook_event_name: 'UserPromptSubmit', prompt: 'old' }, { launchToken: 'old' })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    facet('old failed')
    server.registerPaneKeyAlias('tab-1:0', PANE, 'pty-1')
    server.registerPaneKeyAlias('tab-1:1', PANE, 'pty-1')
    server.clearPaneKeyAliasesForPty('pty-1')
    expect(clears).toEqual([{ paneKey: PANE }])
    expect(stallCleared).toBe(1)
    await post({ hook_event_name: 'UserPromptSubmit', prompt: 'fresh' }, { launchToken: 'new' })
    expect(row()).toMatchObject({ state: 'working', prompt: 'fresh', launchToken: 'new' })
    expect(row()?.programStatus).toBeUndefined()

    await vi.advanceTimersByTimeAsync(10 * 60_000)
    facet('live facet')
    server.registerPaneKeyAlias('tab-1:0', PANE, 'pty-dead')
    server.clearPaneKeyAliasesForPty('pty-dead', { shouldClearStablePaneKey: () => false })
    expect(server.resolvePaneAuthorityOwner('tab-1:0')).toBe('tab-1:0')
    expect(stallCleared).toBe(1)
    expect(server.getHydratedLaunchTokenHashForPaneKey(PANE)).toBe(
      createHash('sha256').update('new').digest('hex')
    )
    expect(row()).toMatchObject({ prompt: 'fresh', programStatus: { message: 'live facet' } })

    ingestProgramStatusOsc(server, '\x1b]7501;state=working:app=claude-code\x07')
    await post({ hook_event_name: 'Stop', last_assistant_message: 'stale', background_tasks: [] })
    const movedFrom = makePaneKey('tab-old', '33333333-3333-4333-8333-333333333333')
    server.transferPaneAuthority(movedFrom, PANE, 'pty-2', undefined, { authorityVerified: false })
    server.clearPaneKeyAliasesForPty('pty-2')
    const codex = { agentType: 'codex' as const, state: 'working' as const, prompt: 'next' }
    server.ingestTerminalStatus({
      paneKey: PANE,
      worktreeId: 'wt-1',
      connectionId: null,
      payload: codex
    })
    vi.advanceTimersByTime(30 * 60_000)
    expect(row()).toMatchObject(codex)

    const replay = () =>
      server.ingestRemote(
        { paneKey: PANE, worktreeId: 'wt-1', source: 'codex', isReplay: true, payload: codex },
        'ssh'
      )
    server.registerPaneKeyAlias('tab-1:0', PANE, 'pty-dead')
    server.reconcileEndedProcessForPaneKeys([PANE], { confirmedExit: 'proven' })
    replay()
    server.registerPaneKeyAlias('tab-1:0', PANE, 'pty-dead')
    server.clearPaneKeyAliasesForPty('pty-dead', { shouldClearStablePaneKey: () => false })
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
    server.registerPaneKeyAlias('tab-1:0', PANE, 'pty-3')
    server.clearPaneKeyAliasesForPty('pty-3')
    replay()
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)
  } finally {
    server.stop()
    vi.useRealTimers()
  }
})
