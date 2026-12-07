// The first-bot card's Skip turns bots off, so it waits on `readKnownNoBot`: every listed host must
// have answered this session with no bot. A kept list, a pending or offline host, or a failed read
// may hide bots.
import { expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type * as KeptLists from './bot-host-kept-lists'
import {
  markBotsListFailed,
  publishBots,
  readBotHostListFailed,
  readKnownNoBot,
  setBotHostListing
} from './bot-catalog-snapshot'

const KEPT: ExecutionHostId = 'runtime:kept'
const KEPT_FAILED: ExecutionHostId = 'runtime:kept-failed'
const NEW: ExecutionHostId = 'runtime:new'

vi.mock('./bot-host-kept-lists', async (importOriginal) => ({
  ...(await importOriginal<typeof KeptLists>()),
  keepBotHostList: () => {},
  readKeptBotHostList: (hostId: string) =>
    hostId === KEPT || hostId === KEPT_FAILED
      ? { bots: [], threadReplies: false, webhooks: undefined, waits: {} }
      : null
}))

const answer = { threadReplies: false, webhooks: undefined }

it('knows there is no bot only once every listed host has answered this session with none', () => {
  expect(readKnownNoBot()).toBe(false)
  publishBots([], answer)
  expect(readKnownNoBot()).toBe(true)

  // A server shown from its kept list, and a new one not read yet (offline or still pending).
  setBotHostListing({
    hosts: [
      { hostId: 'local', state: 'live' },
      { hostId: KEPT, state: 'live' },
      { hostId: NEW, state: 'offline' }
    ],
    updateNeeded: []
  })
  expect(readKnownNoBot()).toBe(false)
  publishBots([], answer, KEPT)
  expect(readKnownNoBot()).toBe(false)

  setBotHostListing({
    hosts: [
      { hostId: 'local', state: 'live' },
      { hostId: KEPT, state: 'live' },
      { hostId: NEW, state: 'live' }
    ],
    updateNeeded: []
  })
  markBotsListFailed(NEW)
  expect(readKnownNoBot()).toBe(false)
  publishBots([], answer, NEW)
  expect(readKnownNoBot()).toBe(true)
})

it('settles a kept host whose first read failed, so nothing waits on it', () => {
  setBotHostListing({
    hosts: [
      { hostId: 'local', state: 'live' },
      { hostId: KEPT_FAILED, state: 'live' }
    ],
    updateNeeded: []
  })
  expect(readBotHostListFailed(KEPT_FAILED)).toBe(false)
  markBotsListFailed(KEPT_FAILED)
  expect(readBotHostListFailed(KEPT_FAILED)).toBe(true)
})
