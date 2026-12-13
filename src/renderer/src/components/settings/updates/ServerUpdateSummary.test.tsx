// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { getRemoteServerUpdateEntryLabel } from '../runtime-environments/updates/RemoteServerUpdateStatus'
import { ServerUpdateSummary } from './ServerUpdateSummary'

afterEach(cleanup)

function server(
  currentVersion: string,
  phase: RemoteServerUpdateEntry['phase'] = 'current'
): RemoteServerUpdateEntry {
  return {
    environmentId: `env-${currentVersion}-${phase}`,
    name: `host-${currentVersion}`,
    phase,
    currentVersion,
    clientVersion: '1.4.281',
    targetVersion: currentVersion,
    progress: null,
    runtimeId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: null,
    error: null
  }
}

// A server's own check can find nothing while it is behind this app (an inactive updater).
it.each([
  ['1.4.270', 'Older than this app'],
  ['1.4.281', 'Up to date'],
  ['1.4.290', 'Up to date']
])('labels a server at rest on %s as "%s"', (version, label) => {
  expect(getRemoteServerUpdateEntryLabel(server(version))).toBe(label)
})

it('counts a server at rest that is behind this app apart from "up to date"', () => {
  render(
    <ServerUpdateSummary
      armed={false}
      entries={[server('1.4.270'), server('1.4.281'), server('1.4.281', 'updated')]}
    />
  )

  expect(screen.getByText('1 older than this app · 2 up to date')).toBeTruthy()
})
