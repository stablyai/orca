// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { GeneralRemoteServerUpdates } from './GeneralRemoteServerUpdates'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function available(environmentId: string): RemoteServerUpdateEntry {
  return {
    environmentId,
    name: environmentId,
    phase: 'available',
    currentVersion: '1.4.270',
    targetVersion: '1.4.281',
    progress: null,
    runtimeId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: { installMode: 'interactive', automatic: true, reason: 'available' },
    error: null
  }
}

// Rows and counts show every actionable server and disable the ones the current check did not
// observe, like the dialog, so buttons and counts never vanish and come back around a check.
it('keeps an Update button and count for a server its check did not cover, disabled', async () => {
  const entries = [available('example-covered'), available('example-uncovered')]
  useAppStore.setState({
    remoteServerUpdates: new Map(entries.map((entry) => [entry.environmentId, entry])),
    remoteServerUpdatesCheckRevision: 0,
    refreshRemoteServerUpdates: async () => ({
      revision: 0,
      fullInventory: false,
      checkedEnvironmentIds: ['example-covered']
    })
  })
  render(
    <TooltipProvider>
      <GeneralRemoteServerUpdates />
    </TooltipProvider>
  )
  expect(screen.getByText('2 ready')).toBeTruthy()

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Servers/ }))
  })
  // The header acts on Start's set, so it names the covered server too; both stay enabled.
  for (const covered of screen.getAllByRole('button', { name: 'Update example-covered' })) {
    expect(covered.hasAttribute('disabled')).toBe(false)
  }
  const uncovered = screen.getByRole('button', { name: 'Update example-uncovered' })
  expect(uncovered.hasAttribute('disabled')).toBe(true)
  expect(screen.getByText('2 ready')).toBeTruthy()
})
