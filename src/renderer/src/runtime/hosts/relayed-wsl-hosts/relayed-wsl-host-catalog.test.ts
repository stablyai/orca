import { describe, expect, it, vi } from 'vitest'
import type {
  RelayedWslHostMachine,
  RelayedWslHostView
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { RelayedWslHostCatalog, RelayVouchWatch } from './relayed-wsl-host-catalog'

const view = (pairedEnvironmentId: string, distro: string): RelayedWslHostView => ({
  environmentId: `relayed-wsl:${pairedEnvironmentId}:${distro}`,
  pairedEnvironmentId,
  pairedName: pairedEnvironmentId,
  label: distro,
  distro,
  relay: 'ready'
})

describe('RelayedWslHostCatalog', () => {
  it('keeps a machine’s last hosts when its list fails, and drops a machine no longer vouching', async () => {
    const answers: (RelayedWslHostMachine[] | Error)[] = [
      [
        { pairedEnvironmentId: 'win', hosts: [view('win', 'Ubuntu')] },
        { pairedEnvironmentId: 'pc', hosts: [view('pc', 'Debian')] }
      ],
      [
        { pairedEnvironmentId: 'win', hosts: null },
        { pairedEnvironmentId: 'pc', hosts: [] }
      ],
      new Error('main went away'),
      [{ pairedEnvironmentId: 'pc', hosts: [view('pc', 'Arch')] }]
    ]
    const published: string[][] = []
    const catalog = new RelayedWslHostCatalog(
      async () => {
        const answer = answers.shift()!
        if (answer instanceof Error) {
          throw answer
        }
        return answer
      },
      (views) => published.push(views.map((host) => host.distro))
    )
    for (let index = 0; index < 4; index += 1) {
      await catalog.refresh()
    }
    expect(published).toEqual([['Ubuntu', 'Debian'], ['Ubuntu'], ['Ubuntu'], ['Arch']])
  })

  it('shares one list among concurrent loads', async () => {
    const list = vi.fn(async () => [{ pairedEnvironmentId: 'win', hosts: [view('win', 'Ubuntu')] }])
    const catalog = new RelayedWslHostCatalog(list, () => {})
    const loads = await Promise.all([catalog.refresh(), catalog.refresh(), catalog.refresh()])
    expect(list).toHaveBeenCalledTimes(1)
    expect(loads.map((hosts) => hosts.length)).toEqual([1, 1, 1])
    await catalog.refresh()
    expect(list).toHaveBeenCalledTimes(2)
  })

  it('queues one fresh read behind an in-flight load on refreshFresh', async () => {
    const first = Promise.withResolvers<RelayedWslHostMachine[]>()
    let calls = 0
    const catalog = new RelayedWslHostCatalog(
      () => {
        calls += 1
        return calls === 1
          ? first.promise
          : Promise.resolve([
              { pairedEnvironmentId: 'win', hosts: [{ ...view('win', 'Ubuntu'), stopped: true }] }
            ])
      },
      () => {}
    )
    const inflight = catalog.refresh()
    const fresh = catalog.refreshFresh()
    first.resolve([{ pairedEnvironmentId: 'win', hosts: [view('win', 'Ubuntu')] }])
    expect((await inflight)[0]?.stopped).toBeUndefined()
    expect((await fresh)[0]?.stopped).toBe(true)
    expect(calls).toBe(2)
  })
})

it('tells a catalog load’s list read from one asked for because something changed', async () => {
  const fresh: (boolean | undefined)[] = []
  const catalog = new RelayedWslHostCatalog(
    async () => [{ pairedEnvironmentId: 'win', hosts: [view('win', 'Ubuntu')] }],
    (_views, _answered, _listed, _machineId, isFresh) => fresh.push(isFresh)
  )
  await catalog.refresh()
  await catalog.refreshFresh('win')
  // Queued behind a catalog load's read, it is still the fresh one.
  const load = catalog.refresh()
  await Promise.all([load, catalog.refreshFresh()])
  expect(fresh).toEqual([false, true, false, true])
})

describe('RelayVouchWatch', () => {
  it('reloads when a machine first vouches, not while the same ones keep vouching', () => {
    const watch = new RelayVouchWatch()
    expect(watch.gained(new Set())).toBe(false)
    expect(watch.gained(new Set(['win']))).toBe(true)
    expect(watch.gained(new Set(['win']))).toBe(false)
    expect(watch.gained(new Set())).toBe(false)
    // Verified again after a disconnect: its hosts are listed again.
    expect(watch.gained(new Set(['win']))).toBe(true)
  })
})
