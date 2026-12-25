import {
  setup,
  window,
  healthy,
  observations,
  query,
  prepareSwitch
} from './manual-switch-limited-agents.test-fixture'
import { createEmptyRateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { Store } from '../../../persistence/loading-store/store'
import { HostAccountMutationQueue } from '../../../providers/accounts/host-account-mutation-queue'
import { credential, harness } from '../../../antigravity/native-account-test-fixtures'
import * as native from '../../../antigravity/native-account-host'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { selectAntigravityAccount } from '../../rpc/methods/accounts/antigravity-account-select'
import * as backend from '../../rpc/methods/accounts/antigravity-chat-backend'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import { HOST_TEST_NOW as NOW } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { beforeEach, expect, it, vi } from 'vitest'
import { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { OrcaRuntimeService } from '../../orca-runtime'
import { makePty, makeRow } from '../../terminal/recovery/terminal-usage-limit.test-fixture'
import { usageLimitedAgents } from './manual-switch-limited-agents'

beforeEach(prepareSwitch)

it.each([
  ['claude', 'with room'],
  ['codex', 'with room'],
  ['antigravity', 'with room'],
  ['antigravity', 'without room']
] as const)(
  'runs recovery only on committed %s host picks %s with silent store writes',
  async (provider, room) => {
    const state = getDefaultPersistedState('/tmp')
    state.settings.automaticAccountSwitching = true
    const store = new Store({ serializedState: JSON.stringify(state) })
    const runtime = new (class extends OrcaRuntimeService {
      seed() {
        vi.spyOn(this.antigravityPaneMoves, 'isInFront').mockResolvedValue(true)
        for (const id of ['limited', 'ordinary', 'inferred']) {
          this.terminalIdentity.createPty(makePty(id))
        }
      }
      protected override getPtyRecordForPaneKey(key: string) {
        return this.ptysById.get(key) ?? null
      }
      protected override paneOfPty(pty?: { ptyId: string } | null) {
        return { paneKey: pty?.ptyId ?? null, tabId: null, recordedAtGraphSequence: 0 }
      }
    })(store)
    const usage = new RateLimitService()
    const terminal = runtime.getAutomaticSwitchRuntime().adapters.get(provider)!.terminal!
    if (provider === 'claude') {
      terminal.hostAccount = () =>
        store.getSettings().activeClaudeManagedAccountIdsByRuntime?.host ?? null
    }
    const seen = vi.spyOn(terminal, 'panes')
    vi.spyOn(runtime, 'getUsageRateLimits').mockReturnValue(usage)
    if (provider === 'antigravity') {
      const fixture = harness(credential('b'))
      await fixture.service.addCurrentAccount()
      fixture.setNative(credential('a'))
      const { accounts } = await fixture.service.addCurrentAccount()
      const id = accounts.find((a) => a.subject === 'b')!.id
      const previous = accounts.find((a) => a.subject === 'a')!.id
      await fixture.service.selectAccount(previous)
      const account = vi
        .spyOn(native, 'getAntigravityAccountService')
        .mockResolvedValue(fixture.service)
      const route = vi
        .spyOn(backend, 'withAntigravityChatBackend')
        .mockImplementation(async (_runtime, _target, s) => s)
      const target = vi.spyOn(AGY_HOST_SELECTION, 'target').mockReturnValue(id)
      await runtime.syncWindowGraph(0, { tabs: [], leaves: [] })
      const paneKey = 'limited'
      runtime.seed()
      runtime.noteAntigravityTerminalLaunched(paneKey, previous)
      const row = makeRow({
        paneKey,
        agentType: provider,
        model: 'gemini-4-neon-high',
        providerSession: { key: 'conversation_id', id: paneKey },
        mainAgent: {
          state: 'done',
          outcome: 'failure',
          stateStartedAt: NOW - 1000,
          failure: { error: 'error', message: 'Individual quota reached. Resets in 2h30m0s.' }
        }
      })
      vi.spyOn(runtime, 'getAgentStatusRowsForPane').mockImplementation((key) => [
        {
          ...row,
          paneKey: key,
          providerSession: { key: 'conversation_id', id: key },
          mainAgent: key === 'ordinary' ? undefined : row.mainAgent
        }
      ])
      vi.spyOn(runtime.agentTransitions, 'latestRow').mockImplementation(
        (key) => runtime.getAgentStatusRowsForPane(key)[0]
      )
      vi.spyOn(runtime.agentTransitions, 'phaseOf').mockReturnValue('done')
      const restart = vi
        .spyOn(runtime, 'restartAgentPaneInPlace')
        .mockResolvedValue({ ok: true, ptyId: 'new', followupAccepted: Promise.resolve(true) })
      terminal.hostAccount = () => id
      const reading = { ...healthy, provider, updatedAt: 0 }
      const bucket = { ...window, name: 'Gemini', id: 'gemini-5h' }
      let revision = 0
      vi.spyOn(usage, 'cachedUsageRevision').mockImplementation(() => revision)
      const subscribed = vi.spyOn(usage, 'onUsageRevision')
      vi.spyOn(usage, 'refreshForAntigravityAccountChange').mockResolvedValue(
        createEmptyRateLimitState()
      )
      vi.spyOn(usage, 'cachedAntigravityAccounts').mockImplementation(() => [
        {
          accountId: id,
          email: null,
          active: true,
          rateLimits: { ...reading, buckets: [bucket] }
        }
      ])
      try {
        const { runningSessions } = await selectAntigravityAccount(
          { target: { runtime: 'host' }, accountId: id, runningSessions: 'restart' },
          runtime
        )
        expect(restart.mock.calls.map(([pty]) => pty)).toEqual(['ordinary', 'inferred'])
        expect(runningSessions).toEqual({ restarting: 3, notMoved: 0 })
        reading.updatedAt = NOW
        bucket.usedPercent = room === 'with room' ? 10 : 100
        revision++
        subscribed.mock.calls[0][0]()
        await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(3))
        expect(restart.mock.calls[2][0]).toBe('limited')
        const prompt = restart.mock.calls[2][1].followupPrompt
        expect(prompt?.split(' ')[0]).toBe(room === 'with room' ? 'Continue' : undefined)
      } finally {
        account.mockRestore()
        route.mockRestore()
        target.mockRestore()
      }
    } else {
      seen.mockResolvedValue([])
      const queue = new HostAccountMutationQueue(provider, store)
      const change = async (host: string) =>
        store.updateSettings(
          provider === 'claude'
            ? { activeClaudeManagedAccountIdsByRuntime: { host, wsl: {} } }
            : { activeCodexManagedAccountIdsByRuntime: { host, wsl: {} } }
        )
      vi.spyOn(usage, 'cachedAccountUsage').mockReturnValue(observations(provider))
      await queue.person(() => change('a'))
      expect(seen).not.toHaveBeenCalled()
      await queue.person(() => change('b'), 'select')
    }
    expect(store.getSettings().automaticAccountSwitchFloors?.[provider]).toBeGreaterThan(0)
    await vi.waitFor(() => expect(seen).toHaveBeenCalledTimes(1))
  }
)

it.each([100, 1000])('bounds scans when a session becomes shared among %i live PTYs', async (n) => {
  const { runtime, settings, panes, terminal, usage, sent, onMove } = setup(true)
  vi.spyOn(runtime, 'watchPtyChanges').mockImplementation((listener) => {
    onMove.mockImplementation((id) => {
      if (id === '0') {
        byId.set('extra', { ...byId.get('1')!, paneKey: 'extra', pty: makePty('extra') })
        listener('extra')
      }
      byId.set(id, { ...byId.get(id)!, pty: makePty(`${id}-new`) })
      listener(id)
      listener(`${id}-new`)
    })
    return () => {}
  })
  const ids = Array.from({ length: n }, (_, j) => String(j))
  const byId = new Map(
    ids.map((id) => [
      id,
      { ...panes[0], paneKey: id, pty: makePty(id), session: { key: 'session_id' as const, id } }
    ])
  )
  const scan = vi.fn(async () => [...byId.values()])
  terminal.panes = scan
  terminal.paneForKey = (id) => byId.get(id) ?? null
  let visits = 0
  terminal.ptyIds = function* () {
    for (const pane of byId.values()) {
      visits++
      yield pane.pty.ptyId
    }
  }
  settings.codexManagedAccounts = ids.map((id) => ({
    id,
    email: id,
    managedHomePath: id,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }))
  const result = await usageLimitedAgents(runtime, query)
  expect(result).toMatchObject({ action: 'continue', agents: [] })
  expect(scan).not.toHaveBeenCalled()
  await usageLimitedAgents(runtime, query, { switchedAt: 200 })
  expect([
    sent.length,
    scan.mock.calls.length,
    visits,
    vi.mocked(usage.cachedAccountUsage).mock.calls.length
  ]).toEqual([n - 1, 2, 2 * n + 1, 1])
  expect(sent).not.toContain('1/1/Continue')
})
