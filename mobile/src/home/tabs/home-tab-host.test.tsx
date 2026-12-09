// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostProfile } from '../../host-catalog/host-profile'
import { resolveHomeTabHost, useHomeTabHost } from './home-tab-host'

const storage = vi.hoisted(() => ({
  getItem: vi.fn<(key: string) => Promise<string | null>>(),
  setItem: vi.fn<(key: string, value: string) => Promise<void>>(async () => {})
}))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: storage }))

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
const paired = [a, b]

describe('resolveHomeTabHost', () => {
  it('keeps the desktop already shown while it is offline', () => {
    let shown: string | null = null
    const ids = [[a, b], [b], [b, a]].map((preferred) => {
      const choice = resolveHomeTabHost({
        picked: null,
        saved: null,
        shown,
        paired,
        hosts: [a, b],
        preferred
      })
      shown = choice.shownHostId
      return choice.host?.id
    })
    expect(ids).toEqual(['a', 'a', 'a'])
  })

  it('shows the saved desktop over the first connected one', () => {
    const choice = resolveHomeTabHost({
      picked: null,
      saved: 'b',
      shown: null,
      paired,
      hosts: [a, b],
      preferred: [a]
    })
    expect(choice.host?.id).toBe('b')
  })

  it('falls back to the first connected desktop when the saved one is unpaired', () => {
    const choice = resolveHomeTabHost({
      picked: null,
      saved: 'gone',
      shown: null,
      paired,
      hosts: [a, b],
      preferred: [b, a]
    })
    expect(choice).toEqual({ host: b, loading: false, shownHostId: 'b' })
  })

  it('returns to the saved desktop once its credentials are ready again', () => {
    const locked = resolveHomeTabHost({
      picked: null,
      saved: 'a',
      shown: null,
      paired,
      hosts: [b],
      preferred: [b]
    })
    const unlocked = resolveHomeTabHost({
      picked: null,
      saved: 'a',
      shown: locked.shownHostId,
      paired,
      hosts: [a, b],
      preferred: [b]
    })
    expect([locked.host?.id, unlocked.host?.id]).toEqual(['b', 'a'])
  })

  it('keeps the shown desktop held while its credentials are unavailable', () => {
    const choice = resolveHomeTabHost({
      picked: null,
      saved: null,
      shown: 'a',
      paired,
      hosts: [b],
      preferred: [b]
    })
    expect(choice).toEqual({ host: b, loading: false, shownHostId: 'a' })
  })

  it('waits for the saved pick before showing a desktop', () => {
    const choice = resolveHomeTabHost({
      picked: null,
      saved: undefined,
      shown: null,
      paired,
      hosts: [a, b],
      preferred: [a]
    })
    expect(choice).toEqual({ host: null, loading: true, shownHostId: null })
  })
})

describe('useHomeTabHost', () => {
  let root: Root | undefined
  let shown: ReturnType<typeof useHomeTabHost> | undefined

  function Probe(props: { preferred: HostProfile[] }) {
    shown = useHomeTabHost('usage', paired, paired, props.preferred)
    return null
  }

  async function render(preferred: HostProfile[]): Promise<void> {
    await act(async () => {
      root!.render(createElement(Probe, { preferred }))
    })
  }

  beforeEach(() => {
    root = createRoot(document.createElement('div'))
    storage.setItem.mockClear()
  })

  afterEach(() => {
    act(() => root!.unmount())
    root = undefined
    shown = undefined
  })

  it.each([
    ['nothing is saved', async () => null],
    [
      'storage cannot be read',
      async () => {
        throw new Error('unavailable')
      }
    ]
  ])('writes nothing until the user picks when %s', async (_case, read) => {
    storage.getItem.mockImplementation(read)
    await render([a, b])
    await render([b])
    expect(shown?.host?.id).toBe('a')
    expect(storage.setItem).not.toHaveBeenCalled()

    await act(async () => shown!.pick('b'))
    expect(shown?.host?.id).toBe('b')
    expect(storage.setItem).toHaveBeenCalledWith('orca:homeTabHost:usage', 'b')
  })
})
