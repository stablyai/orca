// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import {
  publicRuntimeEnvironment,
  connectedRuntimeStatus
} from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import * as rpc from '@/runtime/rpc/calls/runtime-rpc-call'
import * as owner from '@/store/slices/runtime-status/views/runtime-status-owner'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../host-scope/settings-host-scope'
import { queuedConsent, useConsentFleet } from './agent-cli-consent-fleet'
import { getAgentCliUpdateCheckDescription } from './behavior/agent-cli-update-check-copy'
import { AgentCliUpdateCheckSetting, MachineUpdates } from './AgentsPane'

const initial = useAppStore.getState()
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  useAppStore.setState(initial, true)
})
function show() {
  const save = vi.fn(async () => {})
  useAppStore.setState({ updateSettingsOrThrow: save })
  render(<AgentCliUpdateCheckSetting settings={createGlobalSettingsFixture({})} />)
  return save
}
it('names the native Claude Code installs that auto-update in the settings search copy', () => {
  expect(getAgentCliUpdateCheckDescription()).toBe(
    'Auto-update native Claude Code installs on macOS and Linux; update other CLIs manually'
  )
})
it('keeps the paired host reminder switch editable without a policy', async () => {
  vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
  const save = show()
  expect(screen.queryByRole('radio', { name: 'Auto-update' })).toBeNull()
  expect(screen.getByRole('radio', { name: 'Update reminder', checked: true })).toBeTruthy()
  const off = screen.getByRole('radio', { name: 'Off' })
  fireEvent.click(off)
  await waitFor(() => {
    expect(save).toHaveBeenCalledWith({ checkAgentCliUpdates: false })
    expect(off.getAttribute('aria-disabled')).not.toBe('true')
  })
})
it.each([undefined, 'auto'] as const)('locks every team segment for %s', (agentCliUpdateMode) => {
  vi.useFakeTimers({ toFake: ['Date'], now: 10000 })
  useAppStore.setState({
    orcaProfileAuthStatus: {
      activeProfileId: 'a',
      configured: true,
      persistence: 'memory-only',
      state: 'connected' as const,
      cloud: { cloudProfileId: 'a', userId: 'a', email: 'person@example.com', linkedAt: 0 },
      capabilities: {
        refreshedAt: 1,
        receivedAt: 10000,
        refreshedAtSource: 'server',
        flags: { team_settings: true },
        teamPolicy: { orgIds: ['a'], agentCliUpdateMode, updateDelayDays: 2 }
      }
    }
  })
  const save = show()
  expect(
    screen.getByText(agentCliUpdateMode ? 'Managed by your team' : 'Waiting for team policy')
  ).toBeTruthy()
  expect(
    screen.getByRole('radio', { name: agentCliUpdateMode ? 'Auto-update' : 'Off', checked: true })
  ).toBeTruthy()
  for (const radio of screen.getAllByRole('radio')) {
    expect(radio.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(radio)
  }
  expect(save).not.toHaveBeenCalled()
})

const local = LOCAL_SETTINGS_HOST_SCOPE
const scope = (environmentId: string) => ({
  target: { kind: 'environment' as const, environmentId },
  available: true
})
const consent = {
  installationId: 'own',
  policy: 'member',
  stored: 'remind',
  effective: 'remind',
  canAuto: true,
  explicit: false,
  revision: 'first'
}
const settings = createGlobalSettingsFixture({})
const statuses = new Map<string, ReturnType<typeof connectedRuntimeStatus>>()
function pair(id: string, installationId = id, capable = true, pairingRevision = 1) {
  const entry = connectedRuntimeStatus(id, 1)
  const status = {
    ...createCompatibleRuntimeStatusResponse(id).result,
    hostDescriptor: { installationId },
    capabilities: capable ? ['agent-cli-consent.v1'] : []
  }
  statuses.set(id, {
    ...entry,
    status,
    snapshot: {
      environmentId: id,
      pairingRevision,
      sequence: 1,
      checkedAt: 1,
      status,
      verification: 'verified',
      transport: 'ready'
    }
  })
  useAppStore.setState({
    runtimeEnvironments: [...statuses.keys()].map((key) =>
      publicRuntimeEnvironment({
        id: key,
        pairingRevision: statuses.get(key)?.snapshot?.pairingRevision
      })
    )
  })
}
const advance = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('desktop machine consent', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    statuses.clear()
    vi.spyOn(owner, 'readRuntimeStatuses').mockReturnValue(statuses)
  })
  afterEach(async () => {
    cleanup()
    await vi.advanceTimersByTimeAsync(60000)
  })
  it('says automatic updates cover only native Claude Code installs on macOS and Linux', async () => {
    vi.spyOn(rpc, 'callRuntimeRpc').mockResolvedValue({
      ...consent,
      stored: 'auto',
      effective: 'auto'
    })
    render(<MachineUpdates settings={settings} hostScope={local} />)
    await advance()
    expect(
      screen.getByText(
        'Only native Claude Code installs on macOS and Linux update automatically; update other CLIs manually'
      )
    ).toBeTruthy()
  })
  it('limits a fleet to four simultaneous requests and four starts per second', async () => {
    const start = vi.fn()
    const gate = Promise.withResolvers<void>()
    const work = Array.from({ length: 120 }, () =>
      queuedConsent(async () => {
        start()
        await gate.promise
      })
    )
    await advance(1500)
    expect(start).toHaveBeenCalledTimes(4)
    gate.resolve()
    await advance(999)
    expect(start).toHaveBeenCalledTimes(8)
    await advance(30000)
    await Promise.all(work)
    expect(start).toHaveBeenCalledTimes(120)
  })
  it('clears local aliases on the first Off read without clearing other installations', async () => {
    pair('self', 'own')
    pair('other')
    const forget = vi.fn()
    useAppStore.setState({ forgetAgentCliUpdateHosts: forget })
    vi.spyOn(rpc, 'callRuntimeRpc')
      .mockResolvedValueOnce({ ...consent, effective: 'off' })
      .mockResolvedValue(consent)
    renderHook(() => useConsentFleet(local))
    await advance()
    await advance()
    expect(forget).toHaveBeenCalledExactlyOnceWith(['', 'self'])
  })
  it('refreshes local pending consent when the team policy resolves', async () => {
    useAppStore.setState({
      orcaProfileAuthStatus: {
        activeProfileId: 'a',
        configured: true,
        persistence: 'memory-only',
        state: 'connected',
        cloud: { cloudProfileId: 'a', userId: 'a', email: 'person@example.com', linkedAt: 0 }
      }
    })
    const call = vi
      .spyOn(rpc, 'callRuntimeRpc')
      .mockResolvedValueOnce({ ...consent, policy: 'pending' })
      .mockResolvedValue(consent)
    const { result } = renderHook(() => useConsentFleet(local))
    await advance()
    expect(result.current.current?.consent?.policy).toBe('pending')
    act(() => useAppStore.setState({ orcaProfileAuthStatus: initial.orcaProfileAuthStatus }))
    await advance()
    expect(result.current.current?.consent?.policy).toBe('member')
    expect(call).toHaveBeenCalledTimes(2)
  })
  it('rechecks ambiguous saves alongside failures and only rewrites missing changes with fresh revisions', async () => {
    pair('missing')
    pair('applied')
    const call = vi.spyOn(rpc, 'callRuntimeRpc').mockResolvedValue(consent)
    const { result } = renderHook(() => useConsentFleet(local))
    await advance()
    act(() => result.current.readAll())
    await advance()
    call.mockImplementation(async (target, method) => {
      if (method.endsWith('Set') || target.kind === 'environment') {
        throw new Error('timeout')
      }
      return { ...consent, revision: 'local-new' }
    })
    act(() => result.current.save('off'))
    await advance(4000)
    expect(result.current.batch?.results.map((r) => r.outcome).sort()).toEqual([
      'failed',
      'unconfirmed',
      'unconfirmed'
    ])
    const off = { ...consent, explicit: true, stored: 'off', effective: 'off' }
    call
      .mockClear()
      .mockImplementation(async (target, method) =>
        method.endsWith('Get') &&
        target.kind === 'environment' &&
        target.environmentId === 'missing'
          ? { ...consent, revision: 'fresh' }
          : off
      )
    act(() => result.current.retry())
    await advance(3000)
    expect(
      call.mock.calls.filter(([, method]) => method.endsWith('Get')).map(([target]) => target)
    ).toEqual([scope('missing').target, scope('applied').target])
    expect(
      call.mock.calls
        .filter(([, method]) => method.endsWith('Set'))
        .map(([target, , params]) => [target, params])
    ).toEqual([
      [local.target, { mode: 'off', expectedRevision: 'local-new' }],
      [scope('missing').target, { mode: 'off', expectedRevision: 'fresh' }]
    ])
    expect(result.current.batch?.results.map((r) => r.outcome).sort()).toEqual([
      'saved',
      'saved',
      'unchanged'
    ])
  })
  it('uses verified compatible snapshots for reads and writes without extra probes', async () => {
    pair('current')
    pair('incompatible')
    pair('checking')
    statuses.get('incompatible')!.snapshot!.status!.minCompatibleRuntimeClientVersion =
      Number.MAX_SAFE_INTEGER
    statuses.get('checking')!.snapshot!.verification = 'checking'
    const call = vi.spyOn(rpc, 'callRuntimeRpc').mockResolvedValue(consent)
    const { result } = renderHook(() => useConsentFleet(scope('current')))
    await advance()
    await advance()
    act(() => result.current.save('off'))
    await advance(2000)
    const remote = call.mock.calls.filter(([target]) => target.kind === 'environment')
    expect(
      remote.map(([target, method, , options]) => [target, method, options?.skipCompatibilityCheck])
    ).toEqual([
      [scope('current').target, 'agentCliUpdate.consentGet', true],
      [scope('current').target, 'agentCliUpdate.consentSet', true]
    ])
  })
  it('keeps a single machine quiet on success and offers an inline retry on failure', async () => {
    const call = vi.spyOn(rpc, 'callRuntimeRpc').mockResolvedValue(consent)
    render(<MachineUpdates settings={settings} hostScope={local} />)
    await advance()
    call.mockRejectedValueOnce(new Error('timeout'))
    fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
    await advance(1000)
    expect(screen.getByRole('alert').textContent).toContain('Failed')
    expect(screen.queryByRole('button', { name: 'Show list' })).toBeNull()
    call.mockResolvedValue({ ...consent, explicit: true, stored: 'off', effective: 'off' })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await advance(1000)
    expect(screen.getByRole('radio', { name: 'Off', checked: true })).toBeTruthy()
    expect(screen.queryByText(/Saved/)).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })
  it('shows an unconfirmed single-machine save once with an inline retry', async () => {
    vi.spyOn(rpc, 'callRuntimeRpc')
      .mockResolvedValueOnce(consent)
      .mockRejectedValue(new Error('timeout'))
    render(<MachineUpdates settings={settings} hostScope={local} />)
    await advance()
    fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
    await advance(1000)
    expect(screen.getAllByText('Unconfirmed')).toHaveLength(1)
    expect(
      screen.getByRole('button', { name: 'Retry' }).closest('[role="alert"]')?.textContent
    ).toContain('Unconfirmed')
    expect(screen.queryByRole('button', { name: 'Show list' })).toBeNull()
  })
  it('avoids a single managed-machine disclosure and duplicate policy copy', async () => {
    vi.spyOn(rpc, 'callRuntimeRpc').mockResolvedValue({
      ...consent,
      policy: 'auto',
      effective: 'auto'
    })
    render(<MachineUpdates settings={settings} hostScope={local} />)
    await advance()
    expect(screen.getAllByText(/Managed/)).toHaveLength(1)
    expect(screen.queryByRole('button')).toBeNull()
  })
  it('pins the local store, collapses aliases and ignores late results after switching', async () => {
    pair('self', 'own')
    pair('remote')
    pair('alias', 'remote')
    const slow = Promise.withResolvers<unknown>()
    const call = vi
      .spyOn(rpc, 'callRuntimeRpc')
      .mockResolvedValueOnce(consent)
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValue({ ...consent, effective: 'off' })
    const { rerender } = render(<MachineUpdates settings={settings} hostScope={scope('alias')} />)
    await advance()
    await advance()
    expect(call).toHaveBeenCalledTimes(2)
    rerender(<MachineUpdates settings={settings} hostScope={local} />)
    slow.resolve({ ...consent, effective: 'auto', stored: 'auto', revision: 'remote' })
    await advance()
    expect(screen.getByRole('radio', { name: 'Update reminder', checked: true })).toBeTruthy()
    expect(screen.getByText('Mixed')).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: 'Off' }))
    await advance()
    expect(call).toHaveBeenLastCalledWith(
      local.target,
      'agentCliUpdate.consentSet',
      { mode: 'off', expectedRevision: 'first' },
      expect.anything()
    )
  })
  it('drops a late answer for a replaced pairing even at the same environment ID', async () => {
    pair('one')
    const slow = Promise.withResolvers<unknown>()
    const call = vi
      .spyOn(rpc, 'callRuntimeRpc')
      .mockResolvedValueOnce(consent)
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValue({ ...consent, effective: 'off', revision: 'replacement' })
    const { result } = renderHook(() => useConsentFleet(scope('one')))
    await advance()
    await advance()
    act(() => pair('one', 'replacement', true, 2))
    await advance()
    slow.resolve({ ...consent, effective: 'auto' })
    await advance()
    expect(call).toHaveBeenCalledTimes(3)
    expect(result.current.current?.consent?.revision).toBe('replacement')
    expect(result.current.current?.consent?.effective).toBe('off')
  })

  it('cancels queued reads when the pane closes and prioritizes the selection', async () => {
    for (let i = 0; i < 20; i++) {
      pair(`server-${i}`)
    }
    const call = vi.spyOn(rpc, 'callRuntimeRpc').mockResolvedValue(consent)
    const { result, unmount } = renderHook(() => useConsentFleet(scope('server-19')))
    await advance()
    await advance()
    expect(call.mock.calls.map(([target]) => target)).toEqual([
      local.target,
      scope('server-19').target
    ])
    act(() => result.current.readAll())
    await advance()
    unmount()
    await advance(20000)
    expect(call).toHaveBeenCalledTimes(5)
  })

  it('keeps older and locked machines read-only with a visible active segment and named outcomes', async () => {
    pair('old', 'old', false)
    pair('managed')
    const call = vi
      .spyOn(rpc, 'callRuntimeRpc')
      .mockResolvedValueOnce({ ...consent, canAuto: false })
      .mockResolvedValue({ ...consent, policy: 'auto', effective: 'auto' })
    const { rerender } = render(<MachineUpdates settings={settings} hostScope={scope('old')} />)
    await advance()
    await advance()
    expect(screen.getByText('Update server to change')).toBeTruthy()
    expect(screen.getByRole('radio', { checked: true }).className).toContain('bg-accent')
    expect(screen.getByRole('combobox').title).toMatch(/Auto-update unavailable/)
    rerender(<MachineUpdates settings={settings} hostScope={scope('managed')} />)
    await advance()
    expect(screen.getByText('Managed by your team')).toBeTruthy()
    for (const button of screen.getAllByRole('radio')) {
      expect(button.className).toContain('cursor-not-allowed')
      fireEvent.click(button)
    }
    expect(call).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Show list' }))
    const list = screen.getByRole('list')
    expect(list.className).toContain('max-h-56 overflow-y-auto')
    expect(list.closest('[aria-live="polite"]')).toBeTruthy()
    expect(list.textContent).toContain('old')
  })
  it('confirms ambiguous writes and retries only failures using the refreshed revision', async () => {
    pair('one')
    pair('two')
    const call = vi
      .spyOn(rpc, 'callRuntimeRpc')
      .mockResolvedValueOnce({ ...consent, explicit: true, stored: 'off', effective: 'off' })
      .mockResolvedValue(consent)
    const { result } = renderHook(() => useConsentFleet(local))
    await advance()
    act(() => result.current.readAll())
    await advance(1000)
    call.mockImplementation(async (target, method) => {
      if (method.endsWith('Set')) {
        throw new Error('timeout')
      }
      return target.kind === 'environment' && target.environmentId === 'one'
        ? { ...consent, stored: 'off', effective: 'off', explicit: true }
        : { ...consent, revision: 'refreshed' }
    })
    act(() => result.current.save('off'))
    await advance(2000)
    expect(result.current.batch?.results.map((r) => r.outcome).sort()).toEqual([
      'failed',
      'saved',
      'unchanged'
    ])
    call
      .mockClear()
      .mockResolvedValue({ ...consent, stored: 'off', explicit: true, effective: 'off' })
    act(() => result.current.retry())
    await advance(1000)
    expect(call).toHaveBeenCalledExactlyOnceWith(
      scope('two').target,
      'agentCliUpdate.consentSet',
      { expectedRevision: 'refreshed', mode: 'off' },
      expect.objectContaining({ expectedEnvironmentPairingRevision: 1 })
    )
  })
  it('reads only this machine and the selected one until the all-machines control opens', async () => {
    pair('one')
    pair('two')
    pair('three')
    const call = vi.spyOn(rpc, 'callRuntimeRpc').mockResolvedValue(consent)
    render(<MachineUpdates settings={settings} hostScope={scope('two')} />)
    await advance(5000)
    expect(call.mock.calls.map(([target]) => target)).toEqual([local.target, scope('two').target])
    const all = screen.getByRole('combobox', { name: 'All connected machines' })
    expect(all.textContent).toBe('Choose…')
    fireEvent.keyDown(all, { key: 'Enter' })
    await advance(5000)
    expect(call).toHaveBeenCalledTimes(4)
    expect(all.textContent).toBe('Update reminder')
  })
  it('saves this machine without waiting behind remote reads', async () => {
    for (const id of ['a', 'b', 'c', 'd']) {
      pair(id)
    }
    const gate = Promise.withResolvers<void>()
    vi.spyOn(rpc, 'callRuntimeRpc').mockImplementation(async (target, method) => {
      if (target.kind === 'environment') {
        await gate.promise
        return consent
      }
      return method.endsWith('Set')
        ? { ...consent, explicit: true, stored: 'off', effective: 'off' }
        : consent
    })
    const { result } = renderHook(() => useConsentFleet(local))
    await advance()
    act(() => result.current.readAll())
    await advance()
    act(() => result.current.save('off', [result.current.current!]))
    await advance()
    expect(result.current.batch?.results.map((r) => r.outcome)).toEqual(['saved'])
    gate.resolve()
  })
  it('ignores host status writes that change nothing the fleet reads', async () => {
    pair('one')
    vi.spyOn(rpc, 'callRuntimeRpc').mockResolvedValue(consent)
    let renders = 0
    renderHook(() => {
      renders++
      return useConsentFleet(local)
    })
    await advance()
    const publish = () =>
      act(() => useAppStore.setState({ runtimeStatusByEnvironmentId: new Map(statuses) }))
    const before = renders
    statuses.get('one')!.snapshot!.checkedAt = 2
    publish()
    expect(renders).toBe(before)
    statuses.get('one')!.snapshot!.transport = 'connecting'
    publish()
    expect(renders).toBe(before + 1)
  })
  it('never sends queued writes through a disconnected or replaced pairing', async () => {
    pair('one')
    const call = vi.spyOn(rpc, 'callRuntimeRpc').mockResolvedValue(consent)
    const { result } = renderHook(() => useConsentFleet(scope('one')))
    await advance()
    await advance()
    const host = result.current.current!
    act(() => result.current.save('off', [host]))
    statuses.delete('one')
    await advance(2000)
    expect(result.current.batch?.results[0].outcome).toBe('unconfirmed')
    expect(call).toHaveBeenCalledTimes(2)
  })
})
