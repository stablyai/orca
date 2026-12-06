// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { ArtifactsSettingsPane } from './ArtifactsSettingsPane'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/components/orca-profiles/use-orca-profile-auth-status-refresh', () => ({
  useOrcaProfileAuthStatusRefresh: () => {}
}))

const rpc = vi.mocked(callRuntimeRpc)

afterEach(() => {
  cleanup()
  rpc.mockReset()
})

function renderPairedPane() {
  render(
    <ArtifactsSettingsPane
      hostScope={{ target: { kind: 'environment', environmentId: 'paired' }, available: true }}
      settings={{ ...getDefaultSettings('/Users/test'), artifactSharingEnabled: true }}
      updateSettings={async () => {}}
    />
  )
  return screen.getByRole('switch', { name: 'Allow publishing public artifact links' })
}

it.each([false, true])(
  'restores confirmed consent %s when write and read-back fail',
  async (confirmed) => {
    const write = Promise.withResolvers<never>()
    const readBack = Promise.withResolvers<never>()
    rpc
      .mockResolvedValueOnce({
        settings: { artifactSharingEnabled: confirmed, artifactSharingBlockedByTeam: false }
      })
      .mockReturnValueOnce(write.promise)
      .mockReturnValueOnce(readBack.promise)

    const toggle = renderPairedPane()
    await waitFor(() => {
      expect(toggle.hasAttribute('disabled')).toBe(false)
      expect(toggle.getAttribute('aria-checked')).toBe(String(confirmed))
    })
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe(String(!confirmed))
    write.reject(new Error('Write failed'))
    await waitFor(() =>
      expect(rpc).toHaveBeenLastCalledWith(
        { kind: 'environment', environmentId: 'paired' },
        'settings.get',
        undefined,
        expect.any(Object)
      )
    )
    readBack.reject(new Error('Read-back failed'))
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe(String(confirmed)))
  }
)

it('shows a read-only publishing switch when the host omits the setting', async () => {
  rpc.mockResolvedValueOnce({ settings: {} })
  const toggle = renderPairedPane()

  await screen.findByText(/^Artifact publishing is unavailable on /)
  expect(toggle.hasAttribute('disabled')).toBe(true)
  expect(toggle.getAttribute('aria-checked')).toBe('false')
})
