// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { getRemoteServerUpdatePhaseLabel } from '../runtime-environments/updates/RemoteServerUpdateStatus'
import { ServerUpdateSummary } from './ServerUpdateSummary'

afterEach(cleanup)

function server(
  currentVersion: string | null,
  phase: RemoteServerUpdateEntry['phase'] = 'current'
): RemoteServerUpdateEntry {
  return {
    environmentId: `env-${currentVersion}`,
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

// Nothing verifies a server's channel or feed, so a server at rest states only version parity.
it.each([
  ['1.4.281', 'Matches this app'],
  ['1.4.290', 'Newer than this app'],
  ['1.4.270', 'Older than this app'],
  [null, 'Version unavailable']
])('labels a resting server at %s as "%s", never "Up to date"', (version, label) => {
  expect(getRemoteServerUpdatePhaseLabel(server(version))).toBe(label)
})

it('counts resting servers by version parity instead of "up to date"', () => {
  render(
    <ServerUpdateSummary
      armed={false}
      entries={[
        server('1.4.281'),
        server('1.4.281', 'updated'),
        server('1.4.290'),
        server('1.4.270'),
        server(null)
      ]}
    />
  )

  expect(
    screen.getByText(
      '1 older than this app · 2 matching this app · 1 newer than this app · 1 with an unknown version'
    )
  ).toBeTruthy()
  expect(screen.queryByText(/up to date/i)).toBeNull()
})
