import { describe, expect, it } from 'vitest'
import {
  adjustPortRefreshBusy,
  isScanRefreshBusy,
  type PortRefreshBusy
} from './port-panel-refresh-busy'

describe('port panel refresh busy', () => {
  it('leaves another host idle while this host is refreshing', () => {
    const busy = adjustPortRefreshBusy(new Map(), 'host-a', 1)
    expect(isScanRefreshBusy(busy, 'host-a')).toBe(true)
    expect(isScanRefreshBusy(busy, 'host-b')).toBe(false)
    expect(isScanRefreshBusy(busy, null)).toBe(false)
  })

  it('stays busy until both a refresh and a stop scan on that host finish', () => {
    let busy: PortRefreshBusy = new Map()
    busy = adjustPortRefreshBusy(busy, 'host-a', 1)
    busy = adjustPortRefreshBusy(busy, 'host-a', 1)
    busy = adjustPortRefreshBusy(busy, 'host-a', -1)
    expect(isScanRefreshBusy(busy, 'host-a')).toBe(true)
    busy = adjustPortRefreshBusy(busy, 'host-a', -1)
    expect(isScanRefreshBusy(busy, 'host-a')).toBe(false)
  })

  it('ignores a late end for a host that is already idle', () => {
    const idle: PortRefreshBusy = new Map()
    expect(adjustPortRefreshBusy(idle, 'host-a', -1)).toBe(idle)
  })
})
