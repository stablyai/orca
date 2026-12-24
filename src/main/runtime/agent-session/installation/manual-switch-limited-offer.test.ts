import {
  setup,
  window,
  query,
  home,
  taskFor,
  prepareSwitch
} from './manual-switch-limited-agents.test-fixture'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { createRootDispatch } from '../../orchestration/db/root-dispatch-test-fixture'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'
import { createQueuedMessageTestRig } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { appendUsageLimitedTurn } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import * as registry from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { beforeEach, expect, it, vi } from 'vitest'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import { makePty } from '../../terminal/recovery/terminal-usage-limit.test-fixture'
import { usageLimitedAgents } from './manual-switch-limited-agents'

beforeEach(prepareSwitch)

it('resumes only a checked conversation and leaves the manual floor in place for its siblings', async () => {
  const { settings, runtime, sent } = setup(false)
  const offer = await usageLimitedAgents(runtime, query)
  expect(offer.action).toBe('offer')
  expect(offer.agents.filter((a) => a.eligible).map((a) => a.id)).toEqual(['one', 'two'])
  const unknown = offer.agents.find((a) => a.id === 'unknown')
  expect(unknown?.eligible).toBe(false)
  const cutIds = [offer.agents.find((a) => a.id === 'two')!.cutId, unknown!.cutId]
  const choose = () => usageLimitedAgents(runtime, query, { switchedAt: offer.switchedAt, cutIds })
  settings.codexShareHistoryAcrossAccounts = false
  await choose()
  expect(sent).toEqual([])
  settings.codexShareHistoryAcrossAccounts = true
  await choose()
  expect(sent).toEqual(['two/two/Continue'])
  expect(settings.automaticAccountSwitchFloors.codex).toBe(200)
  settings.automaticAccountSwitchFloors.codex = 300
  await choose()
  expect(sent).toHaveLength(1)
})

it.each([100, 1000])(
  'discovers, continues, and stops on supersession in O(1) scans across %i panes without an orchestration database',
  async (n) => {
    const { runtime, terminal, panes, sent, onMove, settings } = setup(false)
    const batch: AutomaticSwitchTerminalPane[] = Array.from({ length: n }, (_, i) => {
      const id = String(i)
      return { ...panes[0], paneKey: id, pty: makePty(id), session: { key: 'session_id', id } }
    })
    const scan = vi.fn(async () => batch)
    terminal.panes = scan
    terminal.paneForKey = (key) => batch[Number(key)] ?? null
    const result = await usageLimitedAgents(runtime, query)
    expect(result.agents).toHaveLength(n)
    expect(result.agents.every((a) => a.eligible)).toBe(true)
    expect(scan).toHaveBeenCalledTimes(1)
    const selection = { switchedAt: 200, cutIds: result.agents.map((a) => a.cutId) }
    await usageLimitedAgents(runtime, query, selection)
    expect(sent).toHaveLength(n)
    expect(existsSync(join(home, 'orchestration.db'))).toBe(false)
    const reads = vi.spyOn(runtime.getAutomaticSwitchRuntime(), 'readCooldowns')
    onMove.mockImplementationOnce(() => settings.automaticAccountSwitchFloors.codex++)
    await usageLimitedAgents(runtime, query, selection)
    expect(reads).toHaveBeenCalledTimes(1)
  }
)

it.each([false, true])(
  'includes background chats and resumable terminals when auto-switch is %s while keeping un-resumable panes excluded',
  async (auto) => {
    let selected = 'a'
    const home = () => ({ variable: 'CODEX_HOME' as const, path: `/homes/${selected}` })
    const rig = await createQueuedMessageTestRig({
      restartable: true,
      attach: { accountHome: home() },
      acquiredAccountHome: home,
      accountKey: () => selected,
      now: () => NOW + 1000,
      usageLimitAutoContinue: {
        accountWitness: () => selected,
        isEnabled: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {},
        manualSwitchAt: () => NOW + 1000
      }
    })
    try {
      const { host, store } = rig
      await vi.waitFor(() =>
        expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
      )
      host.deps.launchAccountHome = async () => home()
      // Tabless background worker chat (no visible tab).
      await store.setSessionTabVisibility(SESSION, false)
      vi.spyOn(store, 'listBackgroundSessionIds').mockReturnValue([SESSION])
      vi.spyOn(store, 'isSessionInBackground').mockImplementation((id) => id === SESSION)
      const { journal } = await host.conversation(SESSION)
      await appendUsageLimitedTurn(journal, {
        fence: store.getRecord(SESSION)!.lease.runtimeFence,
        resetsAt: NOW + 60000
      })
      selected = 'b'
      await vi.waitFor(async () => {
        const stopped = await host.usageLimitContinue.selected.list('codex', NOW + 1000, () => true)
        expect(stopped.map((row) => row.eligible)).toEqual([true])
      })
      const { runtime, settings, sent } = setup(auto)
      const db = new OrchestrationDb(':memory:')
      runtime.setOrchestrationDb(db)
      const chat = createRootDispatch(db, taskFor(db).id, `orca_session_id:${SESSION}`)
      const hostRead = vi.spyOn(registry, 'getStructuredAgentSessionHost').mockReturnValue(host)
      try {
        settings.automaticAccountSwitchFloors = { codex: NOW + 1000 }
        if (!auto) {
          const result = await usageLimitedAgents(runtime, query)
          expect(result.action).toBe('offer')
          expect(result.agents.filter((a) => a.eligible).map((a) => a.id)).toEqual([
            SESSION,
            'one',
            'two'
          ])
          expect(result.agents.find((a) => a.id === 'unknown')?.eligible).toBe(false)
          db.completeDispatch(chat.id)
          createRootDispatch(db, taskFor(db).id, `orca_session_id:${SESSION}`)
          await usageLimitedAgents(runtime, query, {
            switchedAt: result.switchedAt,
            cutIds: [result.agents[0].cutId]
          })
          expect(await journal.reads.pendingSubmissions()).toHaveLength(0)
          const fresh = await usageLimitedAgents(runtime, query)
          const scan = vi.spyOn(runtime.getAutomaticSwitchRuntime().paneMover.holders, 'scan')
          vi.spyOn(host.usageLimitContinue.selected, 'list').mockImplementationOnce(async () => {
            settings.automaticAccountSwitchFloors.codex++
            return []
          })
          await usageLimitedAgents(runtime, query)
          expect(scan).not.toHaveBeenCalled()
          settings.automaticAccountSwitchFloors = { codex: NOW + 1000 }
          await usageLimitedAgents(runtime, query, {
            switchedAt: result.switchedAt,
            cutIds: fresh.agents.map((a) => a.cutId)
          })
        } else {
          await usageLimitedAgents(runtime, query, { switchedAt: NOW + 1000 })
        }
        expect(sent).toEqual(['one/one/Continue', 'two/two/Continue'])
      } finally {
        hostRead.mockRestore()
        db.close()
      }
      const pending = await journal.reads.pendingSubmissions()
      expect(pending.filter((x) => x.origin === 'host')).toHaveLength(1)
    } finally {
      await rig.dispose()
    }
  }
)

it('offers stops from every other account with their own labels', async () => {
  const { runtime, settings, terminal } = setup(false)
  settings.managedAccountDisplayNames = { codex: { a: 'Same', c: 'Same' } }
  terminal.paneAccount = (pane) =>
    pane.paneKey === 'two' ? 'c' : pane.paneKey === 'one' ? 'a' : 'b'
  const result = await usageLimitedAgents(runtime, query)
  expect(result.agents.map((a) => a.spentAccountLabel)).toEqual(['Same (a)', 'Same (c)'])
  expect(result.agents.map((a) => a.spentAccountId)).toEqual(['a', 'c'])
})

it('never offers a stopped terminal sharing a session with a working pane', async () => {
  const { runtime, panes } = setup(false)
  panes[4].session = panes[0].session
  const result = await usageLimitedAgents(runtime, query)
  expect(result.agents.filter((a) => a.eligible).map((a) => a.id)).toEqual(['two'])
})

it.each(['old reading', 'recent reading from before reset'] as const)(
  'continues the picked terminal after the destination refreshes its %s',
  async (scenario) => {
    const { runtime, usage, sent } = setup(false)
    const read = usage.cachedAccountUsage('codex', true)
    const entry = [...read.values()][0]
    entry.updatedAt = scenario === 'old reading' ? NOW - STALE_THRESHOLD_MS - 1 : NOW - 2000
    if (scenario === 'recent reading from before reset') {
      entry.session = { ...window, usedPercent: 100, resetsAt: NOW - 1000 }
    }
    let revision = 0
    vi.spyOn(usage, 'cachedUsageRevision').mockImplementation(() => revision)
    const subscribed = Promise.withResolvers<void>()
    let notify = () => {}
    vi.spyOn(usage, 'onUsageRevision').mockImplementation((listener) => {
      notify = listener
      subscribed.resolve()
      return () => {}
    })
    const pending = usageLimitedAgents(runtime, query)
    await Promise.race([pending, subscribed.promise])
    entry.updatedAt = NOW
    entry.session = window
    revision++
    notify()
    const offer = await pending
    const cutIds = offer.agents.filter((a) => a.id === 'two' && a.eligible).map((a) => a.cutId)
    await usageLimitedAgents(runtime, query, { switchedAt: offer.switchedAt, cutIds })
    expect(sent).toEqual(['two/two/Continue'])
  }
)
