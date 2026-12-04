// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { LinearIntegrationCard } from './linear-integration-card'

const { skillRowMounts } = vi.hoisted(() => ({ skillRowMounts: vi.fn() }))

// The skill row asks its host for an install plan each time it mounts.
vi.mock('../../skills/setup/linear-agent-skill-install-cta', () => ({
  LinearAgentSkillInstallCta: () => {
    useEffect(() => void skillRowMounts(), [])
    return null
  }
}))
vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  ensureRuntimeEnvironmentCompatible: async () => null
}))
const { hostCall } = vi.hoisted(() => ({
  hostCall: vi.fn<(call: { method: string }) => Promise<unknown>>(() => new Promise(() => {}))
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-environment-call', () => ({
  callRuntimeEnvironmentWithRevision: (call: { method: string }) => hostCall(call)
}))

afterEach(cleanup)

it('keeps the card mounted when the Host menu crosses between the default host and another', () => {
  vi.stubGlobal('api', { linear: { status: () => new Promise(() => {}) } })
  // @ts-expect-error -- happy-dom's window is the global the card reads `window.api` from.
  window.api = { linear: { status: () => new Promise(() => {}) } }
  expect(useAppStore.getState().settings?.activeRuntimeEnvironmentId ?? null).toBeNull()
  const other = {
    target: { kind: 'environment', environmentId: 'host-a' },
    available: true
  } as const
  const card = render(
    <LinearIntegrationCard hostScope={{ target: { kind: 'local' }, available: true }} />
  )
  card.rerender(<LinearIntegrationCard hostScope={other} />)
  card.rerender(
    <LinearIntegrationCard hostScope={{ target: { kind: 'local' }, available: true }} />
  )
  expect(skillRowMounts).toHaveBeenCalledTimes(1)
  vi.unstubAllGlobals()
})

it('offers Re-check beside a picked host’s listed access, the only way to read it again', async () => {
  const workspace = {
    id: 'ws-1',
    organizationId: 'org-1',
    organizationName: 'Host Org',
    displayName: 'Host Tester',
    email: null
  }
  hostCall.mockImplementation(async ({ method }) => ({
    ok: true,
    result:
      method === 'settings.get'
        ? { settings: { hostSettingWrites: ['linear'] } }
        : { connected: true, viewer: workspace, workspaces: [workspace] }
  }))
  const card = render(
    <LinearIntegrationCard
      hostScope={{ target: { kind: 'environment', environmentId: 'host-a' }, available: true }}
    />
  )
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  const reads = (): number =>
    hostCall.mock.calls.filter(([call]) => call.method === 'linear.status').length
  expect(card.getByText('Host Org')).toBeTruthy()
  expect(reads()).toBe(1)
  await act(async () => {
    fireEvent.click(card.getByRole('button', { name: 'Re-check' }))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  expect(reads()).toBe(2)
})
