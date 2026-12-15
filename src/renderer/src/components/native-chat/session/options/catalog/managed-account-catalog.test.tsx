// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { createGlobalSettingsFixture } from '../../../../../../../shared/settings/global-settings-test-fixture'
import { nextCatalogSelection } from '../../../../../../../shared/settings/managed-catalog-selection'
import { structuredAgentSessionSeedCatalog } from '../../../../../../../shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import { createStructuredAgentSessionOptionRecord } from '../../../../../../../shared/agent-session/options/reconciliation/structured-agent-session-option-state'
import { useHostModelCatalogUpgrade } from './use-host-model-catalog-upgrade'

const { calls, saved, waits, replies } = vi.hoisted(() => ({
  calls: new Array<string>(),
  saved: new Array<string>(),
  waits: new Array<string>(),
  replies: new Map<string, unknown>()
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: async (
    _target: unknown,
    method: string,
    params: { sessionId: string; savedOnly?: boolean; waitForListing?: boolean }
  ) => {
    if (method === 'agentSession.modelCatalog') {
      if (params.waitForListing) {
        waits.push(params.sessionId)
      }
      if (params.savedOnly) {
        saved.push(params.sessionId)
        return { origin: 'unknown', listingInProgress: true }
      }
      calls.push(params.sessionId)
      return replies.get(params.sessionId) ?? { origin: 'unknown' }
    }
    return { origin: 'unknown' }
  }
}))
const target = { kind: 'local' } as const
const noop = () => {}
afterEach(() => {
  cleanup()
  calls.length = saved.length = waits.length = 0
  replies.clear()
  useAppStore.setState({ settings: null, catalogSelection: undefined })
})

function managedCatalogFixture(agent: 'claude' | 'codex') {
  const patch = (host: string) =>
    agent === 'codex'
      ? {
          activeCodexManagedAccountId: host,
          activeCodexManagedAccountIdsByRuntime: { host, wsl: {} }
        }
      : {
          activeClaudeManagedAccountId: host,
          activeClaudeManagedAccountIdsByRuntime: { host, wsl: {} }
        }
  const roster = (ids: string[], changed?: string) => {
    const accounts = ids.map((id) => ({
      id,
      email: `${id}@example.test`,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: changed === id ? 2 : 1,
      managedHomePath: id,
      managedAuthPath: id,
      authMethod: 'subscription-oauth' as const
    }))
    return agent === 'codex'
      ? { codexManagedAccounts: accounts }
      : { claudeManagedAccounts: accounts }
  }
  let settings = createGlobalSettingsFixture({ ...patch('a'), ...roster(['a', 'b']) })
  useAppStore.setState({ settings })
  const change = async (updates: Partial<typeof settings>, auto = false) => {
    const catalogSelection = nextCatalogSelection(
      settings,
      updates,
      useAppStore.getState().catalogSelection,
      auto
    )
    settings = { ...settings, ...updates }
    await act(async () => {
      useAppStore.setState({ settings, catalogSelection })
    })
  }
  const optionCatalog = structuredAgentSessionSeedCatalog(agent)!
  return { patch, roster, change, optionCatalog }
}

it.each(['claude', 'codex'] as const)(
  'keeps a hidden %s exit passive after an automatic switch unless the destination reauthenticates',
  async (agent) => {
    const { patch, roster, change, optionCatalog } = managedCatalogFixture(agent)
    const mount = (sessionId: string) =>
      renderHook(
        ({ enabled, running }) =>
          useHostModelCatalogUpgrade({
            agent,
            sessionId,
            target,
            optionCatalog,
            enabled,
            newLaunch: false,
            providerRunning: running,
            fence: 1,
            receiveCatalog: noop,
            activeOptionRecordRef: useRef(createStructuredAgentSessionOptionRecord(agent)),
            updateOptionState: noop
          }),
        { initialProps: { enabled: false, running: true } }
      )
    const resting = mount('resting')
    const reauthenticated = mount('reauthenticated')
    await change(patch('b'), true)
    const stopped = { enabled: false, running: false }
    resting.rerender(stopped)
    reauthenticated.rerender(stopped)
    const visible = { ...stopped, enabled: true }
    resting.rerender(visible)
    resting.rerender(stopped)
    resting.rerender(visible)
    expect(calls).toEqual([])
    expect(saved).toEqual(['resting', 'resting'])
    expect(waits).toEqual([])
    resting.unmount()
    await change(roster(['a', 'b'], 'b'))
    reauthenticated.rerender(visible)
    expect(calls).toEqual(['reauthenticated'])
  }
)

it.each(['claude', 'codex'] as const)(
  'keeps automatic %s selection quiet across running, stopped and new chats',
  async (agent) => {
    const { patch, roster, change, optionCatalog } = managedCatalogFixture(agent)
    const panes = ['running', 'stopped', 'new'].map((sessionId) =>
      renderHook(() =>
        useHostModelCatalogUpgrade({
          agent,
          sessionId,
          target,
          optionCatalog,
          enabled: true,
          newLaunch: sessionId === 'new',
          providerRunning: sessionId === 'running',
          fence: 1,
          receiveCatalog: noop,
          activeOptionRecordRef: useRef(createStructuredAgentSessionOptionRecord(agent)),
          updateOptionState: noop
        })
      )
    )
    expect(calls.splice(0)).toEqual(['running', 'stopped', 'new'])
    await change(patch('b'), true)
    expect(saved.splice(0).sort()).toEqual(['new', 'running', 'stopped'])
    expect(waits).toEqual([])
    await change(roster(['c', 'b', 'a']))
    await change(roster(['a', 'b', 'c'], 'c'))
    expect(calls).toEqual([])
    await act(async () => panes[2]!.result.current.demandModelCatalog())
    expect(calls.splice(0)).toEqual(['new'])
    await change(roster(['a', 'b', 'c'], 'a'))
    expect(calls.splice(0)).toEqual(['running'])
    await change(roster(['a', 'b', 'c'], 'b'))
    expect(calls.splice(0).sort()).toEqual(['new', 'running', 'stopped'])
    await change(roster(['a', 'b', 'c']))
    expect(calls.splice(0).sort()).toEqual(['new', 'stopped'])
    await change(patch('a'))
    expect(calls.sort()).toEqual(['new', 'running', 'stopped'])
  }
)

it.each(['claude', 'codex'] as const)(
  'rebinds %s chats without discovery or listing waits on a cold destination',
  async (agent) => {
    const optionCatalog = structuredAgentSessionSeedCatalog(agent)!
    const home = (host: string) =>
      agent === 'codex'
        ? {
            activeCodexManagedAccountId: host,
            activeCodexManagedAccountIdsByRuntime: { host, wsl: {} }
          }
        : {
            activeClaudeManagedAccountId: host,
            activeClaudeManagedAccountIdsByRuntime: { host, wsl: {} }
          }
    const settings = createGlobalSettingsFixture(home('a'))
    useAppStore.setState({ settings })
    const owners = new Map<string, object>()
    const received: unknown[] = []
    const receiveCatalog = (answer: unknown) => received.push(answer)
    const mount = (
      sessionId: string,
      { running = true, enabled = true, paired = false, newLaunch = false } = {}
    ) => {
      const demandOwner = owners.get(sessionId) ?? {}
      owners.set(sessionId, demandOwner)
      const destination = paired
        ? { kind: 'environment' as const, environmentId: 'paired' }
        : target
      return renderHook(
        ({ running, enabled, fence, turnId }) =>
          useHostModelCatalogUpgrade({
            demandOwner,
            agent,
            sessionId,
            target: destination,
            optionCatalog,
            enabled,
            newLaunch,
            providerRunning: running,
            fence,
            turnId,
            receiveCatalog,
            activeOptionRecordRef: useRef(createStructuredAgentSessionOptionRecord(agent)),
            updateOptionState: noop
          }),
        { initialProps: { running, enabled, fence: 1, turnId: '' } }
      )
    }
    const stale = Promise.withResolvers<unknown>()
    replies.set('switch', stale.promise)
    replies.set('held', {
      origin: 'unknown',
      unavailable: { reason: 'notSignedIn', account: 'system' }
    })
    const switching = mount('switch')
    const healthy = mount('healthy')
    const delayed = mount('late')
    const stopped = mount('stopped', { running: false })
    const hidden = mount('hidden', { running: false, enabled: false })
    const restored = mount('restored', { running: false, enabled: false, paired: true })
    const launch = mount('launch', {
      running: false,
      enabled: false,
      paired: true,
      newLaunch: true
    })
    const held = mount('held')
    const paired = mount('paired', { paired: true })
    await act(async () => {})
    expect(held.result.current.unavailable?.reason).toBe('notSignedIn')
    const rest = { running: false, enabled: true, fence: 1, turnId: '' }
    stopped.rerender({ ...rest, enabled: false })
    expect(calls.splice(0)).toEqual(['switch', 'healthy', 'late', 'stopped', 'held', 'paired'])
    received.length = 0
    saved.length = 0
    await act(async () => {
      useAppStore.setState({
        settings: { ...settings, ...home('b') },
        catalogSelection: nextCatalogSelection(settings, home('b'), undefined, true)
      })
    })
    switching.rerender(rest)
    switching.rerender({ ...rest, running: true, fence: 2 })
    held.rerender({ ...rest, turnId: 'ended' })
    delayed.rerender(rest)
    stopped.rerender(rest)
    hidden.rerender(rest)
    paired.rerender({ ...rest, fence: 2 })
    stopped.unmount()
    const remounted = mount('stopped', { running: false })
    await act(async () => stale.resolve({ origin: 'probe', listingInProgress: true }))
    expect(calls).toEqual([])
    expect(waits).toEqual([])
    expect(received).toEqual([])
    expect(saved).toEqual(
      expect.arrayContaining(['healthy', 'switch', 'late', 'stopped', 'held', 'paired', 'hidden'])
    )
    saved.length = 0
    restored.rerender(rest)
    restored.rerender({ ...rest, enabled: false })
    restored.rerender(rest)
    expect(saved).toEqual(['restored', 'restored'])
    expect(calls).toEqual([])
    await act(async () => restored.result.current.demandModelCatalog())
    launch.rerender(rest)
    expect(calls.splice(0)).toEqual(['restored', 'launch'])
    expect(waits).toEqual([])
    await act(async () => remounted.result.current.demandModelCatalog())
    await act(async () => healthy.result.current.demandModelCatalog())
    await act(async () => paired.result.current.demandModelCatalog())
    expect(calls.splice(0)).toEqual(['stopped', 'healthy', 'paired'])
    await act(async () => held.result.current.demandModelCatalog())
    expect(held.result.current.unavailable?.reason).toBe('notSignedIn')
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    held.rerender({ ...rest, turnId: 'resumed' })
    expect(calls).toEqual(['held', 'held', 'held'])
  }
)
