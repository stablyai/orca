import * as restored from '../../../pty/host-env/saved-resume-record'
import { resumeAccountErrors } from '#shared/terminal/pty/lifecycle/pane-attach-only-view'
import { discoverWaitingPanes } from './manual-switch-waiting-panes'
import { createClaudeAccountRouting } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-claude-account-routing.test-fixture'
import { matchTerminalPaneAccount } from '../../terminal/identity/terminal-pane-account-match'
import * as paths from '../../../codex/configuration/homes/codex-home-paths'
import { makeRow } from '../../terminal/recovery/terminal-usage-limit.test-fixture'
import {
  peekTerminalPaneAccount,
  resetTerminalPaneAccountRegistryForTests
} from '../../../pty/pane/terminal-pane-account-registry'
import { setSelectedClaudeAccountIdForTarget } from '../../../claude-accounts/selection/runtime-selection'
import { setSelectedCodexAccountIdForTarget } from '../../../codex-accounts/account-management/runtime-selection'
import * as telemetry from '../../../telemetry/client'
import * as moves from '../../../providers/accounts/manual-account-moves'
import { manualSwitch, watchSelectionReceipts } from './manual-switch-offer'
import { selectedMoveTarget } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-selected'
import { claudeService, fixture, holdOtherMoves } from './manual-switch-offer.test-fixture'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { afterEach, assert, expect, it, vi } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { desktopSelection } from '../../../providers/accounts/host-account-mutation-queue'
import {
  ask,
  rig,
  startCodexTurn,
  storedTurnEnd
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-manual-account-move.test-fixture'
import {
  HOST_TEST_SESSION as id,
  HOST_TEST_THREAD as threadId,
  HOST_TEST_NOW
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
afterEach(() => {
  resetTerminalPaneAccountRegistryForTests()
  vi.restoreAllMocks()
})

it('admits only the original desktop once and leaves an idle chat on its exact history without another start', async () => {
  const { select, list, answer, home } = await fixture()
  try {
    await select('other')
    const { manualSwitchId } = await select(null)
    const [a, b] = await Promise.all([list(manualSwitchId!), list(manualSwitchId!)])
    expect(a).toEqual(b)
    expect(a).toMatchObject({ action: 'offer', count: 1, liveCount: 1, workingCount: 0 })
    assert(a.action === 'offer')
    expect(await answer(a.offerId, 'paired:other')).toEqual({ action: 'none' })
    vi.spyOn(rig.host, 'currentWork').mockRejectedValueOnce(new Error('read failed'))
    expect(await Promise.all([answer(a.offerId), answer(a.offerId)])).toEqual([
      { action: 'admitted' },
      { action: 'none' }
    ])
    expect((await select(null)).manualSwitchId).toBeUndefined()
    await vi.waitFor(() =>
      expect(rig.store.getRecord(id)?.pendingAccountMove).toEqual({
        accountId: null,
        launchFence: 1
      })
    )
    expect(rig.host.reads.agentRunning(id)).toBe(false)
  } finally {
    rmSync(home, { force: true, recursive: true })
  }
})

it('does not report a chat closed since the question as left behind', async () => {
  const track = vi.spyOn(telemetry, 'track').mockReturnValue(true)
  const { select, list, answer, runtime, home } = await fixture()
  try {
    await select('other')
    const { manualSwitchId } = await select(null)
    vi.spyOn(rig.host, 'currentWork').mockRejectedValueOnce(new Error('read failed'))
    expect(await list(manualSwitchId!)).toEqual({ action: 'none' })
    expect(track).toHaveBeenLastCalledWith('account_session_move', {
      provider: 'codex',
      stage: 'list_failed',
      unread: 1
    })
    const offer = await list(manualSwitchId!)
    assert(offer.action === 'offer')
    await rig.store.setSessionTabVisibility(id, false)
    expect(await answer(offer.offerId)).toEqual({ action: 'admitted' })
    const status = {
      provider: 'codex',
      version: 1,
      accountId: null,
      statusId: offer.offerId
    } as const
    await vi.waitFor(async () =>
      expect(await manualSwitch(runtime, 'desktop', status)).toEqual({
        action: 'progress',
        done: true,
        skipped: {}
      })
    )
    expect(track).toHaveBeenLastCalledWith(
      'account_session_move',
      expect.objectContaining({ stage: 'finished', offered: 1, moved: 0, gone: 1 })
    )
  } finally {
    rmSync(home, { force: true, recursive: true })
  }
})

it('offers what a move left behind when the same account is picked again, and then nothing', async () => {
  const { select, list, answer, home, store, account } = await fixture()
  try {
    store.updateSettings({ codexManagedAccounts: [account, { ...account, id: 'a' }] })
    await select('other')
    const move = vi.spyOn(rig.host, 'moveAccount')
    move.mockResolvedValueOnce({ outcome: 'refused', reason: 'worker-changed' })
    const pick = async () => list((await select(null)).manualSwitchId!)
    for (const settled of [1, 2]) {
      // Closing the question answers nothing, so the next pick asks again.
      expect(await pick()).toMatchObject({ action: 'offer', count: 1 })
      const offer = await pick()
      expect(offer).toMatchObject({ action: 'offer', count: 1 })
      assert(offer.action === 'offer')
      expect(await answer(offer.offerId)).toEqual({ action: 'admitted' })
      await vi.waitFor(() => expect(move.mock.settledResults).toHaveLength(settled))
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect(await pick()).toEqual({ action: 'none' })
  } finally {
    rmSync(home, { force: true, recursive: true })
  }
})

vi.mock('../../../macos-keychain/generic-password', async (original) => ({
  ...(await original<object>()),
  readKeychainPassword: async () => null
}))

it('returns the desktop receipt before the Claude selection queue settles', async () => {
  const { home, runtime, store } = await fixture()
  try {
    const service = claudeService(store, home)
    const adapter = runtime.parts.usageLimits.getAutomaticSwitchRuntime().adapters.get('claude')!
    adapter.idle = service.accountMutationIdle
    adapter.terminal!.hostAccount = () => 'a'
    watchSelectionReceipts(runtime, store, async (_pick, batch) => {
      discoverWaitingPanes(_pick, batch)
      batch.rows.set('x', async () => ({ key: 'x', live: false, run: async () => {} }))
    })
    const pick = () => desktopSelection(service.selectAccount('a'), 'a', 'desktop')
    const marker = () => store.getSettings().activeClaudeManagedAccountIdsByRuntime?.hostPick
    const target = { provider: 'claude', version: 1, accountId: 'a' } as const
    const list = async () =>
      manualSwitch(runtime, 'desktop', {
        ...target,
        manualSwitchId: (await pick()).manualSwitchId!
      })
    store.updateSettings({
      activeClaudeManagedAccountId: 'a',
      activeClaudeManagedAccountIdsByRuntime: {
        host: 'a',
        wsl: {},
        hostPick: { id: 'a', by: 'automatic' }
      }
    })
    vi.spyOn(paths, 'getOrcaUserDataPath').mockReturnValue(home)
    const transcriptPath = join(home, 'sleeping.jsonl')
    writeFileSync(transcriptPath, 'used')
    const sleeping = makeRow({
      agentType: 'claude',
      paneKey: 'aaaaaaaa-0000-4000-8000-000000000001:bbbbbbbb-0000-4000-8000-000000000001',
      paneSleep: { ptyId: 'slept', incarnationId: 'original' },
      providerSession: { key: 'session_id', id: 'sleeping-session', transcriptPath }
    })
    vi.spyOn(runtime.parts.agents, 'getAgentProviderSessionRows').mockReturnValue([sleeping])
    vi.spyOn(runtime.parts.agents, 'getAgentStatusRowsForPane').mockReturnValue([sleeping])
    const router = createClaudeAccountRouting().install(home, () => {
      throw new Error('unexpected launch')
    })
    try {
      const alreadyThere = makeRow({
        ...sleeping,
        providerSession: {
          key: 'session_id',
          id: 'same',
          transcriptPath: join(router.homeA.path, 'projects', 'repo', 'same.jsonl')
        }
      })
      mkdirSync(join(router.homeA.path, 'projects', 'repo'), { recursive: true })
      writeFileSync(alreadyThere.providerSession!.transcriptPath!, 'used')
      vi.mocked(runtime.parts.agents.getAgentProviderSessionRows).mockReturnValueOnce([
        alreadyThere
      ])
      adapter.terminal!.resumePaneAccount = () => undefined
      expect(await list()).toMatchObject({ action: 'offer', count: 1 })
      const { paneKey } = sleeping
      router.settings.activeClaudeManagedAccountIdsByRuntime = {
        host: 'a',
        wsl: {},
        hostPick: { id: 'a', by: 'person', keep: true }
      }
      adapter.terminal!.resumePaneAccount = () => 'removed'
      vi.spyOn(runtime.parts.agents, 'getAgentRowsForProviderSession').mockReturnValue([sleeping])
      vi.spyOn(restored, 'savedResumeRecord').mockReturnValue({
        paneKey,
        worktreeId: 'w',
        agent: 'claude',
        providerSession: sleeping.providerSession!,
        prompt: '',
        state: 'waiting',
        capturedAt: 1,
        updatedAt: 1
      })
      const statuses = runtime.parts.records.paneStarts.startStatuses
      statuses.set(paneKey, { status: 'failed', reason: resumeAccountErrors.removed })
      expect(await list()).toMatchObject({ action: 'offer', count: 2 })
      statuses.clear(paneKey)
    } finally {
      router.uninstall()
    }
    adapter.terminal!.resumePaneAccount = () => 'old-account'
    const empty = join(home, 'empty.jsonl')
    writeFileSync(empty, '')
    vi.mocked(runtime.parts.agents.getAgentProviderSessionRows).mockReturnValueOnce([
      sleeping,
      ...[undefined, empty].map((path, index) =>
        makeRow({
          ...sleeping,
          paneKey: `unused-${index}`,
          providerSession: { key: 'session_id', id: `unused-${index}`, transcriptPath: path }
        })
      )
    ])
    const first = await list()
    expect(first).toMatchObject({ count: 2 })
    assert(first.action === 'offer')
    const second = await list()
    assert(second.action === 'offer')
    expect(await manualSwitch(runtime, 'desktop', { ...target, offerId: first.offerId })).toEqual({
      action: 'none'
    })
    expect(marker()?.keep).toBe(true)
    expect(peekTerminalPaneAccount('slept')).toBeNull()
    expect(
      await manualSwitch(runtime, 'desktop', { ...target, offerId: second.offerId })
    ).toMatchObject({ action: 'admitted' })
    expect(marker()).toEqual({ id: 'a', by: 'person' })
    await pick()
    expect(marker()).toEqual({ id: 'a', by: 'person' })
    store.updateSettings({
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: {
        host: null,
        wsl: {},
        hostPick: { id: null, by: 'person', keep: true }
      }
    })
    const saved = peekTerminalPaneAccount('slept')
    expect(
      matchTerminalPaneAccount(saved, {
        provider: 'claude',
        paneKey: sleeping.paneKey,
        incarnationId: 'original',
        sessionId: 'sleeping-session'
      })
    ).toEqual({ matched: true, accountId: 'a' })
    expect(saved).toMatchObject({
      accountId: 'a',
      sessionId: 'sleeping-session',
      incarnationId: 'original'
    })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('moves all twelve counted chats when the last turn ends while two moves are in progress', async () => {
  const { home, select, list, answer } = await fixture(true)
  try {
    await select('other')
    const second = await select(null)
    const { gate, moved, others } = holdOtherMoves(id)
    const offer = await list(second.manualSwitchId!)
    expect(offer).toMatchObject({ count: 12 })
    assert(offer.action === 'offer')
    expect(await answer(offer.offerId)).toEqual({ action: 'admitted' })
    await vi.waitFor(() => expect(moved).toHaveLength(2))
    const active = (await rig.host.currentWork(id))!.activeTurn()!
    assert(active.item.body.kind === 'turn')
    await rig.journal().appendItem(
      { provider: 'codex', threadId, turnId: 'work', ordinal: 0 },
      {
        ...active.item.body,
        state: 'completed',
        outcome: 'success',
        completedAt: HOST_TEST_NOW + 1
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    gate.resolve()
    await vi.waitFor(() =>
      expect(rig.store.getRecord(id)?.pendingAccountMove?.accountId).toBeNull()
    )
    expect(moved).toEqual(others)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('lets work that started after the question finish, without asking again', async () => {
  const track = vi.spyOn(telemetry, 'track').mockReturnValue(true)
  const { home, select, list, answer } = await fixture()
  try {
    const h = rig.host.collaboratorsForTests()
    await h.serialize(id, () => h.lifetime.stopAgent(id, { cause: 'host-stop' }))
    await select('other')
    const offer = await list((await select(null)).manualSwitchId!)
    expect(offer).toMatchObject({ action: 'offer', liveCount: 0 })
    assert(offer.action === 'offer')
    await startCodexTurn(await rig.workingSend())
    expect(await answer(offer.offerId)).toEqual({ action: 'admitted' })
    await vi.waitFor(() =>
      expect(rig.store.getRecord(id)?.pendingAccountMove?.accountId).toBeNull()
    )
    expect(rig.host.reads.agentRunning(id)).toBe(true)
    expect((await rig.host.currentWork(id))?.working()).toBe(true)
    await vi.waitFor(async () =>
      expect(await list((await select(null)).manualSwitchId!)).toEqual({ action: 'none' })
    )
    expect(
      track.mock.calls.filter(([, props]) => 'stage' in props && props.stage === 'asked')
    ).toHaveLength(1)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('calls a chat working only while its agent is, and never cuts off work it did not warn about', async () => {
  const { home, select, list, answer } = await fixture(true)
  try {
    await select('other')
    const working = await list((await select(null)).manualSwitchId!)
    expect(working).toMatchObject({ action: 'offer', liveCount: 1, workingCount: 1 })
    const turnItemId = (await rig.host.currentWork(id))!.activeTurn()!.item.itemId
    await ask('approval', turnItemId)
    await select('other')
    const waiting = await list((await select(null)).manualSwitchId!)
    expect(waiting).toMatchObject({ action: 'offer', liveCount: 1, workingCount: 0 })
    assert(waiting.action === 'offer')
    await ask('approval', turnItemId, 'yes')
    expect(await answer(waiting.offerId)).toEqual({ action: 'admitted' })
    await vi.waitFor(() =>
      expect(rig.store.getRecord(id)?.pendingAccountMove?.accountId).toBeNull()
    )
    expect(await storedTurnEnd(turnItemId)).toBe('running')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('admits once and moves ready chats while six starts and the last send are pending', async () => {
  const { home, select, list, answer } = await fixture(false, 'b')
  const starts = Promise.withResolvers<void>()
  try {
    const { gate, moved, others } = holdOtherMoves(id)
    const offer = await list((await select('b')).manualSwitchId!)
    assert(offer.action === 'offer')
    const sending = await rig.workingSend()
    const busy = new Set(others.slice(0, 6))
    vi.spyOn(rig.host.reads, 'agentStarting').mockImplementation((key) => busy.has(key))
    vi.spyOn(rig.host.reads, 'startAttemptsEnded').mockReturnValue(starts.promise)
    expect(await answer(offer.offerId)).toEqual({ action: 'admitted' })
    await vi.waitFor(() => expect(moved).toHaveLength(2))
    expect((await select('b')).manualSwitchId).toBeUndefined()
    gate.resolve()
    await vi.waitFor(() => expect(moved).toEqual(others.slice(6)))
    busy.clear()
    starts.resolve()
    await rig.settleAccepted(sending, 'work')
    await vi.waitFor(() => expect(rig.store.getRecord(id)?.pendingAccountMove?.accountId).toBe('b'))
    expect(new Set(moved)).toEqual(new Set(others))
  } finally {
    starts.resolve()
    rmSync(home, { recursive: true, force: true })
  }
})

it('lists the successor after the first continuation even across two more picks', async () => {
  const { home, select, list, answer } = await fixture(true, 'b')
  try {
    const offer = await list((await select('b')).manualSwitchId!)
    assert(offer.action === 'offer')
    const release = rig.holdNextStart()
    expect(await answer(offer.offerId)).toEqual({ action: 'admitted' })
    await vi.waitFor(() => expect(rig.starts).toHaveBeenCalledTimes(2))
    await select('other')
    const { manualSwitchId } = await select(null)
    let answered = false
    const next = list(manualSwitchId!, null).finally(() => {
      answered = true
    })
    release()
    await vi.waitFor(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
    expect(answered).toBe(false)
    await rig.settleAccepted(rig.dispatch.mock.calls[1][0].clientMessageId, 'continued')
    expect(await next).toMatchObject({ action: 'offer', count: 1, liveCount: 1 })
    expect(rig.store.getRecord(id)?.launchedAccount?.accountId).toBe('b')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('lists again when the selected home no longer overrides the login', async () => {
  const { home, select, list } = await fixture(true, 'b')
  try {
    const pick = await select('b')
    writeFileSync(join(home, '.env'), 'CODEX_ACCESS_TOKEN=override')
    expect(await list(pick.manualSwitchId!)).toEqual({ action: 'none' })
    writeFileSync(join(home, '.env'), '')
    expect(await list(pick.manualSwitchId!)).toMatchObject({ action: 'offer', count: 1 })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('lets a handed-over limit recovery resolve its target inside the move', async () => {
  const { home, queue, runtime } = await fixture(false, 'b')
  try {
    const record = rig.store.getRecord(id)!
    const target = selectedMoveTarget({
      ...rig.host.deps,
      usageLimitAutoContinue: Object.assign({}, rig.host.deps.usageLimitAutoContinue, {
        automaticSwitchAdapters: runtime.parts.usageLimits.getAutomaticSwitchRuntime().adapters,
        accountWitness: () => 'same'
      })
    })
    await queue.runMoves(async () => {
      const result = target({
        record,
        provider: 'codex',
        cut: { turnItemId: 'stopped', chain: 0, resetsAt: 2, turnEndedAt: 1 },
        binding: {
          witness: 'same',
          runtimeFence: record.lease?.runtimeFence,
          launchFence: record.launchedAccount?.fence
        }
      })
      assert(result.kind === 'move')
      expect(result.target.current()).toBe(true)
    })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('turns an automatic pick into a hand pick once, without undoing Move all', () => {
  const guard = vi.spyOn(moves, 'manualAccountMovesEnabled')
  for (const set of [setSelectedClaudeAccountIdForTarget, setSelectedCodexAccountIdForTarget]) {
    const auto = { host: 'b', wsl: {}, hostPick: { id: 'b', by: 'automatic' } } as const
    guard.mockReturnValue(false)
    const moved = set(auto, 'b', undefined, 'person')
    expect(moved.hostPick).toEqual({ id: 'b', by: 'person' })
    guard.mockReturnValue(true)
    expect(set(auto, 'b', undefined, 'person').hostPick).toEqual({
      id: 'b',
      by: 'person',
      keep: true
    })
    expect(set(moved, 'b', undefined, 'person').hostPick).toEqual(moved.hostPick)
  }
})

it.each(['desktop', 'paired:web', 'mobile'])(
  'moves only the named limited turn before asking about other sessions for %s',
  async (owner) => {
    const { home, runtime, store } = await fixture()
    try {
      const service = claudeService(store, home)
      const adapter = runtime.parts.usageLimits.getAutomaticSwitchRuntime().adapters.get('claude')!
      adapter.idle = service.accountMutationIdle
      adapter.terminal!.hostAccount = () => 'a'
      const moved: string[] = []
      watchSelectionReceipts(runtime, store, async (_pick, batch) => {
        for (const key of ['pressed', 'other']) {
          batch.rows.set(key, async () => ({
            key,
            live: false,
            limitTurn: 'limit',
            run: async () => {
              moved.push(key)
              return undefined
            }
          }))
        }
      })
      store.updateSettings({
        activeClaudeManagedAccountId: 'a',
        activeClaudeManagedAccountIdsByRuntime: {
          host: 'a',
          wsl: {},
          hostPick: { id: 'a', by: 'automatic' }
        }
      })
      const select = (turnItemId: string) =>
        desktopSelection(service.selectAccount('a'), 'a', owner, {
          sessionId: 'pressed',
          turnItemId
        })
      await select('old')
      const result = await select('limit')
      await vi.waitFor(() => expect(moved).toEqual(['pressed']))
      expect(store.getSettings().activeClaudeManagedAccountIdsByRuntime?.hostPick?.keep).toBe(true)
      if (owner !== 'mobile') {
        expect(
          await manualSwitch(runtime, owner, {
            provider: 'claude',
            version: 1,
            accountId: 'a',
            manualSwitchId: result.manualSwitchId!
          })
        ).toMatchObject({ action: 'offer', count: 1 })
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }
)

it('releases automatic switching when a confirmed move never settles', async () => {
  const f = await fixture(false, 'b')
  const started = Promise.withResolvers<void>()
  watchSelectionReceipts(f.runtime, f.store, async (_, batch) => {
    batch.rows.set('one', async () => ({
      key: 'one',
      live: true,
      run: () => {
        started.resolve()
        return new Promise<never>(() => {})
      }
    }))
  })
  try {
    const offer = await f.list((await f.select('b')).manualSwitchId!)
    assert(offer.action === 'offer')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    await f.answer(offer.offerId)
    await started.promise
    await vi.advanceTimersByTimeAsync(631_000)
    expect(
      await manualSwitch(f.runtime, 'desktop', {
        version: 1,
        provider: 'codex',
        accountId: 'b',
        statusId: offer.offerId
      })
    ).toMatchObject({ done: true, skipped: { unconfirmed: 1 } })
    expect(await f.queue.automaticSwitchIfIdle(async () => 'switched')).toBe('switched')
  } finally {
    vi.useRealTimers()
    rmSync(f.home, { recursive: true, force: true })
  }
})
