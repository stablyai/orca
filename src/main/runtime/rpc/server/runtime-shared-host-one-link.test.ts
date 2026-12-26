// Agents shared from one computer, over the real Relay path with a stand-in cell that admits only so
// many connections: each teammate's Orca holds one link, on which every share still signs in alone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as LanesModule from '../../../../shared/remote-runtime/protocol/relay-link-lanes'
import { SHARED_HOST_ONE_LINK_TEST_SWITCH } from '../../../bots/team-share/shared-host-one-link-switch'
import { withTeamSharingOn } from '../../../bots/team-share/team-sharing-switch.test-fixture'
import {
  startShareHostBehindCappedCell,
  type TestShare
} from '../testing/share-host-behind-capped-cell.test-fixtures'
import {
  teammateDesktop,
  type OpenedShare,
  type ShareHost
} from '../testing/teammate-desktop.test-fixtures'

const limits = vi.hoisted(() => ({ lanes: 64 }))
vi.mock('../../../../shared/remote-runtime/protocol/relay-link-lanes', async (original) => ({
  ...(await original<typeof LanesModule>()),
  get MAX_LANES_PER_LINK() {
    return limits.lanes
  }
}))

withTeamSharingOn()
// The owner's half of the switch; each desktop below has its own.
beforeEach(() => vi.stubEnv(SHARED_HOST_ONE_LINK_TEST_SWITCH, '1'))

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  limits.lanes = 64
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const TIMEOUT = 30_000
const BOTS = ['bot-1', 'bot-2', 'bot-3']

const sharesOf = (host: ShareHost, accountId: string): TestShare[] =>
  host.shares.filter((share) => share.accountId === accountId)

async function call(opened: OpenedShare, method: string, params?: unknown): Promise<unknown> {
  const id = `call-${Math.random()}`
  opened.channel!.sendText(JSON.stringify({ id, deviceToken: '', method, params }))
  return vi.waitFor(() => {
    const answer = opened.answers().find((text) => text.includes(id))
    expect(answer).toBeDefined()
    return JSON.parse(answer!)
  })
}

describe('agents shared from one computer', () => {
  it(
    'a lane refuses another teammate’s share, and a key that isn’t the share’s own',
    async () => {
      const host = await startShareHostBehindCappedCell(cleanups, {
        bots: BOTS,
        accounts: ['ann', 'bob'],
        capacity: 8
      })
      const desktop = teammateDesktop(host, cleanups)
      const [ann, annSecond, annThird] = sharesOf(host, 'ann')
      const [bob] = sharesOf(host, 'bob')
      const link = desktop.shareLink(ann!).open()
      expect(await link.live).toBe(true)
      const asked = vi.spyOn(host.server.getBotShareDevices()!, 'lookupDeviceKey')
      // Room for that link alone, so only a lane of it could let another share in.
      host.cellState.capacity = 1
      expect(await desktop.shareLink(bob!).open().live).toBe(4429)
      expect(await desktop.shareLink(annSecond!, annThird!).open().live).not.toBe(true)
      expect(asked.mock.calls.flat()).toEqual(
        expect.arrayContaining([bob!.deviceId, annThird!.deviceId])
      )
      expect(await call(link, 'status.get')).toMatchObject({ ok: true })
    },
    // A real host and cell: each case waits on a few dials over loopback.
    TIMEOUT
  )
})
