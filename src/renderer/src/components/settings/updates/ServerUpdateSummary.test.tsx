// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { ServerUpdateSummary } from './ServerUpdateSummary'

afterEach(cleanup)

function failedEntry(environmentId: string): RemoteServerUpdateEntry {
  return {
    environmentId,
    name: environmentId,
    phase: 'failed',
    currentVersion: '1.4.276',
    targetVersion: '1.4.276',
    progress: null,
    runtimeId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: { installMode: 'interactive', automatic: true, reason: 'available' },
    error: 'Download failed',
    failedTargetVersion: '1.4.277-rc.1'
  }
}

// A kept diagnostic offers no action, but its row still reads "Update failed", so the folded
// summary counts it too; a withdrawn server's failure does not count.
it('counts every failure on a still-paired server, actionable or not', () => {
  const kept = failedEntry('example-kept')
  const withdrawn = failedEntry('example-withdrawn')
  render(
    <ServerUpdateSummary
      entries={[kept, withdrawn]}
      armed={false}
      isActionable={() => false}
      isWithdrawn={(entry) => entry === withdrawn}
    />
  )
  expect(screen.getByText('1 failed')).toBeTruthy()
})
