// Guards PR #69308 (STA-30131): every bot item write nudges the Slack drain, and on an Orca server
// `signedInAccount()` reads the profile index from disk, so a pass with nothing to send never calls it.
import { expect, it, vi } from 'vitest'
import { CONNECTOR_ITEM_ASK_CARD_FEATURE } from '../../../shared/connector-cloud-features'
import { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import type { ConnectorMachine } from '../../connector-cloud/connector-machine'
import { BotItemSlackDrain } from './bot-item-slack-drain'

async function profileReadsForWrites(
  writes: number,
  features: ReadonlySet<string> | null
): Promise<number> {
  let reads = 0
  const cloud = new ConnectorCloud({
    userDataPath: '/nonexistent',
    origin: 'https://cloud.invalid',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the account readers never touch the machine.
    machine: {} as ConnectorMachine,
    account: () => {
      reads += 1
      return 'acct-1'
    },
    isFenced: () => false,
    mintFor: () => {
      throw new Error('not minted here')
    }
  })
  const gate = vi.fn(() => features)
  const drain = new BotItemSlackDrain({
    enabled: () => false,
    existingStore: async () => null,
    accountId: () => cloud.signedInAccount(),
    knownAccountId: () => cloud.knownAccount(),
    hostId: () => 'host-1',
    cloudFeatures: gate,
    bot: () => undefined,
    linkOfChat: async () => null,
    sync: async () => ({ ok: false, status: null, error: null, retryAfterMs: null }),
    note: async () => {}
  })
  reads = 0
  for (let write = 1; write <= writes; write++) {
    drain.nudge()
    await new Promise((resolve) => setImmediate(resolve))
    // Its own pass each time, not coalesced into the last.
    expect(gate).toHaveBeenCalledTimes(write)
  }
  drain.dispose()
  return reads
}

it('reads no profile per item write when there is nothing to send', async () => {
  const cards = new Set([CONNECTOR_ITEM_ASK_CARD_FEATURE])
  for (const features of [null, cards]) {
    expect(await profileReadsForWrites(10, features)).toBe(0)
    expect(await profileReadsForWrites(100, features)).toBe(0)
  }
})
