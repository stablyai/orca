import { expect, it } from 'vitest'
import { findGridCellWorkspace } from './use-grid-view-pruning'

// A catalog keyed by host: a bare lookup answers only when the ID is on one host.
function catalog(rows: Record<string, string[]>) {
  return (id: string, host?: string): string | undefined => {
    const hosts = rows[id] ?? []
    if (host) {
      return hosts.includes(host) ? `${id}@${host}` : undefined
    }
    return hosts.length === 1 ? `${id}@${hosts[0]}` : undefined
  }
}

it('a cell recorded on a host is live only on that host', () => {
  // The SSH copy is gone; only the local twin remains.
  const lookup = catalog({ f: ['local'] })
  expect(findGridCellWorkspace(lookup, 'f', 'ssh:box', 'local')).toBeUndefined()
  expect(findGridCellWorkspace(catalog({ f: ['local', 'ssh:box'] }), 'f', 'ssh:box', 'local')).toBe(
    'f@ssh:box'
  )
})

it('a cell without a recorded host takes a unique copy, else its project host’s', () => {
  expect(findGridCellWorkspace(catalog({ f: ['ssh:box'] }), 'f', undefined, 'local')).toBe(
    'f@ssh:box'
  )
  expect(findGridCellWorkspace(catalog({ f: ['local', 'ssh:box'] }), 'f', undefined, 'local')).toBe(
    'f@local'
  )
})
