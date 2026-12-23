import { describe, expect, it } from 'vitest'
import { boundHostList } from './bounded-host-list'

const ids = (hosts: readonly { id: string }[]): string[] => hosts.map((host) => host.id)

describe('boundHostList', () => {
  it('finds a host label stored decomposed (NFD) from a composed query', () => {
    const hosts = [{ id: 'nfd', label: 'Café host'.normalize('NFD') }]
    expect(ids(boundHostList(hosts, { query: 'Café' }).shown)).toEqual(['nfd'])
  })

  it('finds a composed label from a decomposed query', () => {
    const hosts = [{ id: 'nfc', label: 'Zürich' }]
    expect(ids(boundHostList(hosts, { query: 'Zürich'.normalize('NFD') }).shown)).toEqual(['nfc'])
  })

  it('matches a decomposed searchText as well as the label', () => {
    const hosts = [{ id: 'notes', label: 'alpha', searchText: 'café notes'.normalize('NFD') }]
    expect(ids(boundHostList(hosts, { query: 'café' }).shown)).toEqual(['notes'])
  })

  it('keeps exact/prefix ranking and plain ASCII matching', () => {
    const hosts = [
      { id: 'prefix', label: 'alpha-one' },
      { id: 'exact', label: 'alpha' },
      { id: 'other', label: 'beta' }
    ]
    expect(ids(boundHostList(hosts, { query: 'ALPHA' }).shown)).toEqual(['exact', 'prefix'])
    expect(ids(boundHostList(hosts, { query: 'nobody' }).shown)).toEqual([])
  })
})
