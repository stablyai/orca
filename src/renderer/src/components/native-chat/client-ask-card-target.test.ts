import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { PairedServerHostRead } from '@/components/bots/hosts/paired-server-host-match'
import { clientAskCardTarget } from './client-ask-card-target'

const MAC = 'dd185177-ed26' // the computer the agent runs on
const SERVER = 'g16-install' // the paired server the asking chat runs on
const LOCAL = LOCAL_EXECUTION_HOST_ID
const G16 = toRuntimeExecutionHostId('env-g16')
const read = (installationId: string): PairedServerHostRead => ({ installationId, servers: [] })
// A card stored before names were resolved: `--to bot:<id>` saved the id as the name.
const OLD_CARD = { toBotId: '00349ff4-aa', toBotName: '00349ff4-aa' }
const client = { installationId: MAC, computer: 'jinwoo’s MacBook Pro' }

describe('an ask card to an agent on a paired computer', () => {
  it('viewed on the agent’s computer, names the agent and not "this computer"', () => {
    const target = clientAskCardTarget({
      card: OLD_CARD,
      client,
      reading: {},
      reads: new Map([
        [LOCAL, read(MAC)],
        [G16, read(SERVER)]
      ]),
      chatHostId: G16,
      bots: [{ id: '00349ff4-aa', name: '4HC3', hostId: LOCAL }]
    })
    expect(target).toEqual({ hostId: LOCAL, name: '4HC3', sameComputer: false })
  })

  it('viewed on the asking computer, names the agent from its answer', () => {
    const target = clientAskCardTarget({
      card: OLD_CARD,
      client,
      reading: { botName: '4HC3' },
      reads: new Map([[LOCAL, read(SERVER)]]),
      chatHostId: LOCAL,
      bots: []
    })
    expect(target).toEqual({ hostId: null, name: '4HC3', sameComputer: false })
  })

  it('still renders an old card with nothing to resolve it by', () => {
    const target = clientAskCardTarget({
      card: OLD_CARD,
      client,
      reading: {},
      reads: new Map(),
      chatHostId: null,
      bots: []
    })
    expect(target.name).toBe('00349ff4-aa')
    expect(target.sameComputer).toBe(false)
  })

  it('says "this computer" only when the agent shares the asking chat’s computer', () => {
    const target = clientAskCardTarget({
      card: { toBotId: 'b1', toBotName: 'Helper' },
      client: { installationId: SERVER, computer: 'g16' },
      reading: {},
      reads: new Map([
        [LOCAL, read(MAC)],
        [G16, read(SERVER)]
      ]),
      chatHostId: G16,
      bots: []
    })
    expect(target.sameComputer).toBe(true)
  })
})
