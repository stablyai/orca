import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  beaconClientFacts,
  startOrcadWorkVerdictBeacon,
  writeWorkVerdictBeacon
} from './orcad-work-verdict-beacon'

describe('orcad work verdict beacon', () => {
  it('writes the verdict with a timestamp the control plane can judge freshness by', async () => {
    const path = join(
      mkdtempSync(join(tmpdir(), 'orcad-beacon-')),
      '.orca-sandbox',
      'work-verdict.json'
    )
    await writeWorkVerdictBeacon(
      path,
      { verdict: 'busy', idleSince: null, lastPtyInputAt: 5 },
      1_000
    )
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      verdict: 'busy',
      idleSince: null,
      lastPtyInputAt: 5,
      at: 1_000
    })
  })

  it('stays off outside an Orca Cloud sandbox', () => {
    let reads = 0
    const stop = startOrcadWorkVerdictBeacon(
      () => null,
      {},
      async () => {
        reads++
        return { verdict: 'idle', idleSince: 1, lastPtyInputAt: null }
      }
    )
    stop()
    expect(reads).toBe(0)
  })
})

describe('orcad work verdict beacon: client facts', () => {
  const activity = (openConnections: number, requestsInFlight: number, lastRequestAt: number) => ({
    openConnections,
    requestsInFlight,
    lastRequestAt
  })

  // A wrong "nobody is connected" lets the control plane sleep a sandbox someone is using.
  it('says connected while any client holds a connection or a request, else when one last did', () => {
    expect(beaconClientFacts(activity(1, 0, 10), 500)).toEqual({ clientConnected: true, clientAt: 500 })
    expect(beaconClientFacts(activity(0, 1, 10), 500)).toEqual({ clientConnected: true, clientAt: 500 })
    expect(beaconClientFacts(activity(0, 0, 10), 500)).toEqual({ clientConnected: false, clientAt: 10 })
    expect(beaconClientFacts(activity(0, 0, 0), 500)).toEqual({ clientConnected: false, clientAt: null })
  })

  it('writes them next to the verdict', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'orcad-beacon-')), 'work-verdict.json')
    await writeWorkVerdictBeacon(
      path,
      { verdict: 'idle', idleSince: 1, lastPtyInputAt: null, clientConnected: false, clientAt: 7 },
      9
    )
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ clientConnected: false, clientAt: 7, at: 9 })
  })
})
