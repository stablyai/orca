import { afterEach, describe, expect, it } from 'vitest'
import { withoutCloudBotHosts } from './cloud-bot-host-exclusion'
import { noteCloudPairingBindings } from './cloud-paired-environment-ids'

const SERVERS = [
  { environmentId: 'box', name: 'Build Box' },
  { environmentId: 'owned', name: 'orca sandbox abcd1234' },
  { environmentId: 'paired', name: 'Fix login (cloud)' },
  { environmentId: 'vm', name: 'orca VM abcd1234' }
]

const SAVED = [
  { id: 'box', name: 'Build Box' },
  { id: 'owned', name: 'orca sandbox abcd1234', source: 'ephemeral-vm' as const },
  { id: 'paired', name: 'Fix login (cloud)' },
  { id: 'vm', name: 'orca VM abcd1234', source: 'ephemeral-vm' as const }
]

afterEach(() => {
  noteCloudPairingBindings({})
})

describe('withoutCloudBotHosts', () => {
  it('drops owned and paired Orca Cloud workspaces and recipe VMs, keeping other servers', async () => {
    noteCloudPairingBindings({ sbx_1: { environmentId: 'paired' } })
    const kept = await withoutCloudBotHosts(SERVERS, async () => SAVED)
    expect(kept.map((server) => server.environmentId)).toEqual(['box'])
  })

  it('keeps every server when the saved list cannot be read', async () => {
    const kept = await withoutCloudBotHosts(SERVERS, async () => {
      throw new Error('store unavailable')
    })
    expect(kept).toEqual(SERVERS)
  })

  it('reads nothing when there are no servers', async () => {
    let reads = 0
    await withoutCloudBotHosts([], async () => {
      reads++
      return SAVED
    })
    expect(reads).toBe(0)
  })
})
