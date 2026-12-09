import { describe, expect, it } from 'vitest'
import type { HostProfile } from '../../host-catalog/host-profile'
import { resolveHomeTabHost } from './home-tab-host'

function host(id: string): HostProfile {
  return {
    id,
    name: id,
    endpoint: `ws://${id}`,
    deviceToken: 'token',
    publicKeyB64: 'key',
    lastConnected: 0
  }
}

const a = host('a')
const b = host('b')

describe('resolveHomeTabHost', () => {
  it('keeps the first shown desktop while the connected order changes', () => {
    let picked: string | null = null
    let saved: string | null | undefined = undefined
    const shown = [[a, b], [a, b], [b], [b, a]].map((preferred) => {
      const choice = resolveHomeTabHost({ picked, saved, hosts: [a, b], preferred })
      if (choice.unsavedHostId) {
        picked = choice.unsavedHostId
        saved = choice.unsavedHostId
      }
      // Storage answers (empty) after the first render.
      saved ??= null
      return choice.host?.id ?? null
    })
    expect(shown).toEqual([null, 'a', 'a', 'a'])
  })

  it('falls back to the first connected desktop when the saved one is unpaired', () => {
    const choice = resolveHomeTabHost({
      picked: null,
      saved: 'gone',
      hosts: [a, b],
      preferred: [b, a]
    })
    expect(choice).toEqual({ host: b, loading: false, unsavedHostId: 'b' })
  })
})
