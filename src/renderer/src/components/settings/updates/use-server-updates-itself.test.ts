// @vitest-environment happy-dom
// A Linux server that loses its switch keeps restarting onto updates with no way to stop it; a Mac
// server that shows one promises updates that never come.
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { connectedRuntimeStatus } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { useAppStore } from '@/store'
import type { RemoteServerUpdateSupport } from '#shared/remote-runtime/host-catalog/remote-server-update'
import { useServerUpdatesItself } from './use-server-updates-itself'

function updatesItself(distribution: RemoteServerUpdateSupport['distribution']): boolean {
  const entry = connectedRuntimeStatus('runtime-1', 1)
  const remoteUpdateSupport: RemoteServerUpdateSupport = {
    installMode: 'supervised-headless-serve',
    automatic: true,
    reason: 'available',
    distribution
  }
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([
      ['server-1', { ...entry, status: { ...entry.status!, remoteUpdateSupport } }]
    ])
  })
  const target = { kind: 'environment', environmentId: 'server-1' } as const
  return renderHook(() => useServerUpdatesItself(target)).result.current
}

it('tells a server that updates itself from an app that only takes updates on request', () => {
  expect(updatesItself({ kind: 'server', arch: 'x64' })).toBe(true)
  expect(updatesItself({ kind: 'app', arch: 'arm64' })).toBe(false)
  // No release that updates itself leaves this out.
  expect(updatesItself(undefined)).toBe(false)
})
