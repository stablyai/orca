// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { useAppStore } from '@/store'
import { clearRuntimeEnvironmentConnectionGenerations } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { useHostSetting, useServerSettingValue, type HostSettingsReply } from './use-host-setting'

type HostCall = { environmentId: string; method: string }

const { compatible, hostCall } = vi.hoisted(() => ({
  compatible: vi.fn(),
  hostCall: vi.fn<(call: HostCall) => Promise<unknown>>()
}))

vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  ensureRuntimeEnvironmentCompatible: (...args: unknown[]) => compatible(...args)
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-environment-call', () => ({
  callRuntimeEnvironmentWithRevision: (call: HostCall) => hostCall(call)
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

function hostStatus(
  environmentId: string,
  sequence: number,
  transport: 'ready' | 'disconnected'
): RuntimeEnvironmentStatus {
  const status = {
    runtimeId: `rt-${environmentId}`,
    rendererGraphEpoch: 1,
    graphStatus: 'ready' as const,
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0
  }
  return {
    status,
    checkedAt: sequence,
    snapshot: {
      environmentId,
      pairingRevision: 1,
      sequence,
      checkedAt: sequence,
      status,
      verification: 'verified',
      transport
    }
  }
}

const read = (settings: HostSettingsReply): boolean | undefined => settings.agentSkillSharingEnabled

function renderSetting(environmentId: string | null) {
  return renderHook(
    (props: { environmentId: string | null }) =>
      useServerSettingValue({
        environmentId: props.environmentId,
        read,
        updateFailedMessage: 'failed'
      }),
    { initialProps: { environmentId } }
  )
}

function sent(environmentId: string, method: string): number {
  return hostCall.mock.calls.filter(
    ([call]) => call.environmentId === environmentId && call.method === method
  ).length
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe('useServerSettingValue host reads', () => {
  beforeEach(() => {
    compatible.mockReset().mockResolvedValue(null)
    hostCall
      .mockReset()
      .mockImplementation(async ({ method }: HostCall) =>
        method === 'settings.update'
          ? { ok: false, error: { code: 'failed', message: 'refused' } }
          : { ok: true, result: { settings: { agentSkillSharingEnabled: true } } }
      )
    clearRuntimeEnvironmentConnectionGenerations()
    useAppStore.getState().retainRuntimeEnvironmentStatuses([])
    useAppStore.getState().setRuntimeEnvironmentStatus('host-a', hostStatus('host-a', 1, 'ready'))
    useAppStore.getState().setRuntimeEnvironmentStatus('host-b', hostStatus('host-b', 1, 'ready'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('sends no read for a pane that closed while the host was still being checked', async () => {
    let admit: (status: null) => void = () => {}
    compatible.mockReturnValue(new Promise<null>((resolve) => (admit = resolve)))
    const first = renderSetting('host-a')
    const second = renderSetting('host-a')
    first.unmount()
    second.unmount()
    admit(null)
    await flush()
    expect(sent('host-a', 'settings.get')).toBe(0)
  })

  it('still sends the shared read while one row of the pane waits for it', async () => {
    let admit: (status: null) => void = () => {}
    compatible.mockReturnValue(new Promise<null>((resolve) => (admit = resolve)))
    const first = renderSetting('host-a')
    const second = renderSetting('host-a')
    first.unmount()
    admit(null)
    await flush()
    expect(sent('host-a', 'settings.get')).toBe(1)
    expect(second.result.current.setting).toEqual({ state: 'ready', value: true })
  })

  it('re-reads after a failed write only while the pane still shows that host', async () => {
    const shown = renderSetting('host-a')
    await flush()
    expect(sent('host-a', 'settings.get')).toBe(1)

    await act(() => shown.result.current.update({ agentSkillSharingEnabled: false }, false))
    await flush()
    expect(sent('host-a', 'settings.get')).toBe(2)
    expect(shown.result.current.setting).toEqual({ state: 'ready', value: true })

    let refuse: (reply: unknown) => void = () => {}
    hostCall.mockImplementationOnce(() => new Promise((resolve) => (refuse = resolve)))
    let write: Promise<void> = Promise.resolve()
    act(() => {
      write = shown.result.current.update({ agentSkillSharingEnabled: false }, false)
    })
    await flush()
    shown.rerender({ environmentId: 'host-b' })
    await flush()
    refuse({ ok: false, error: { code: 'failed', message: 'refused' } })
    await act(() => write)
    await flush()
    expect(sent('host-a', 'settings.get')).toBe(2)
    expect(sent('host-b', 'settings.get')).toBe(1)
  })

  it('keeps a later edit the host saved when an earlier one fails', async () => {
    const shown = renderSetting('host-a')
    await flush()

    let refuse: (reply: unknown) => void = () => {}
    let save: (reply: unknown) => void = () => {}
    hostCall
      .mockImplementationOnce(() => new Promise((resolve) => (refuse = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (save = resolve)))
    let first: Promise<void> = Promise.resolve()
    act(() => {
      first = shown.result.current.update({ agentSkillSharingEnabled: false }, false)
    })
    await flush()
    let second: Promise<void> = Promise.resolve()
    await act(async () => {
      refuse({ ok: false, error: { code: 'failed', message: 'refused' } })
      await first
      second = shown.result.current.update({ agentSkillSharingEnabled: false }, false)
    })
    await flush()
    save({ ok: true, result: { settings: { agentSkillSharingEnabled: false } } })
    await act(() => second)
    await flush()
    expect(shown.result.current.setting).toEqual({ state: 'ready', value: false })
  })

  it('shares one read with the other rows on a host switch after a failed write', async () => {
    const other = renderSetting('host-a')
    const failed = renderSetting('host-a')
    await flush()
    await act(() => failed.result.current.update({ agentSkillSharingEnabled: false }, false))
    await flush()

    other.rerender({ environmentId: 'host-b' })
    failed.rerender({ environmentId: 'host-b' })
    await flush()
    expect(sent('host-b', 'settings.get')).toBe(1)
    expect(failed.result.current.setting).toEqual({ state: 'ready', value: true })
  })

  it('re-reads after a failed write once a read that began before it has answered', async () => {
    let answer: (reply: unknown) => void = () => {}
    hostCall.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    const shown = renderSetting('host-a')
    await flush()
    await act(() => shown.result.current.update({ agentSkillSharingEnabled: true }, true))
    hostCall.mockImplementationOnce(async () => ({
      ok: true,
      result: { settings: { agentSkillSharingEnabled: false } }
    }))
    answer({ ok: true, result: { settings: { agentSkillSharingEnabled: true } } })
    await flush()
    await flush()
    expect(sent('host-a', 'settings.get')).toBe(2)
    expect(shown.result.current.setting).toEqual({ state: 'ready', value: false })
  })

  it('still reports the value of a setting the host would refuse to change', async () => {
    hostCall.mockImplementation(async () => ({
      ok: true,
      result: { settings: { nestWorkspaces: true, hostSettingWrites: [] } }
    }))
    const row = renderHook(() =>
      useHostSetting({
        owner: { kind: 'environment', environmentId: 'host-a' },
        settingKey: 'nestWorkspaces',
        localSettings: { nestWorkspaces: false },
        updateLocalSettings: () => {},
        updateFailedMessage: 'failed'
      })
    )
    await flush()
    expect(row.result.current.setting).toEqual({ state: 'ready', value: true })
    expect(row.result.current.readOnly).toBe(true)
  })

  it('reads again when contact returns, not when it is lost', async () => {
    renderSetting('host-a')
    await flush()
    expect(sent('host-a', 'settings.get')).toBe(1)

    act(() => {
      useAppStore
        .getState()
        .setRuntimeEnvironmentStatus('host-a', hostStatus('host-a', 2, 'disconnected'))
    })
    await flush()
    expect(sent('host-a', 'settings.get')).toBe(1)

    act(() => {
      useAppStore.getState().setRuntimeEnvironmentStatus('host-a', hostStatus('host-a', 3, 'ready'))
    })
    await flush()
    expect(sent('host-a', 'settings.get')).toBe(2)
  })
})
