import { expect, it, vi } from 'vitest'

const netFetch = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ net: { fetch: netFetch } }))

import { fetchNudge } from './nudges/nudge-campaign'
import { fetchChangelog } from './releases/updater-changelog'

it('does not fetch upstream promotional or release content', async () => {
  await expect(fetchNudge()).resolves.toBeNull()
  await expect(fetchChangelog('2.0.0', '1.0.0')).resolves.toBeNull()
  expect(netFetch).not.toHaveBeenCalled()
})
