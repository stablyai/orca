// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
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
vi.mock('@/runtime/rpc/calls/runtime-rpc-environment-call', () => ({
  callRuntimeEnvironmentWithRevision: () => new Promise(() => {})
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
