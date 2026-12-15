import { describe, expect, it, vi } from 'vitest'
import type {
  RelayedWslHostMachine,
  RelayedWslHostView
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import {
  isRelayedWslMachineUnverified,
  markRelayedWslMachineUnverified
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import {
  forgetRelayedWslMachines,
  RelayedWslHostCatalog,
  RelayVouchWatch
} from './relayed-wsl-host-catalog'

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

it('drops a removed machine’s hosts at once, and a list read sent before its removal keeps them gone', async () => {
  const beforeRemoval = Promise.withResolvers<RelayedWslHostMachine[]>()
  const answers: Promise<RelayedWslHostMachine[]>[] = [
    Promise.resolve([
      { pairedEnvironmentId: 'win', hosts: [view('win', 'Ubuntu')] },
      { pairedEnvironmentId: 'pc', hosts: [view('pc', 'Debian')] }
    ]),
    beforeRemoval.promise,
    // Paired again under the same id: a read sent since lists its hosts again.
    Promise.resolve([
      { pairedEnvironmentId: 'win', hosts: [view('win', 'Ubuntu')] },
      { pairedEnvironmentId: 'pc', hosts: [view('pc', 'Debian')] }
    ])
  ]
  const published: { distros: string[]; answered: readonly string[]; machineId?: string }[] = []
  const catalog = new RelayedWslHostCatalog(
    () => answers.shift()!,
    (views, answered, _listed, machineId) =>
      published.push({ distros: views.map((host) => host.distro), answered, machineId })
  )
  await catalog.refresh()
  const sentBeforeRemoval = catalog.refresh()

  catalog.forget('win')
  // Published under the removed machine's id, so no other machine's host status is read for it.
  expect(published.at(-1)).toEqual({ distros: ['Debian'], answered: ['pc'], machineId: 'win' })

  beforeRemoval.resolve([
    { pairedEnvironmentId: 'win', hosts: [view('win', 'Ubuntu')] },
    { pairedEnvironmentId: 'pc', hosts: [view('pc', 'Debian')] }
  ])
  expect((await sentBeforeRemoval).map((host) => host.distro)).toEqual(['Debian'])
  expect(published.at(-1)?.answered).toEqual(['pc'])

  expect((await catalog.refresh()).map((host) => host.distro).sort()).toEqual(['Debian', 'Ubuntu'])
})

it('sends a new list read for a machine paired again while a read from before its removal is out', async () => {
  const beforeRemoval = Promise.withResolvers<RelayedWslHostMachine[]>()
  const afterRepairAnswer = Promise.withResolvers<RelayedWslHostMachine[]>()
  const reads = [beforeRemoval.promise, afterRepairAnswer.promise]
  const list = vi.fn(() => reads.shift()!)
  const catalog = new RelayedWslHostCatalog(list, () => {})
  const sentBeforeRemoval = catalog.refresh()

  catalog.forget('win')
  // Paired again: this refresh can't join the read sent before the removal.
  const afterRepair = catalog.refresh()
  expect(list).toHaveBeenCalledTimes(2)

  // The old read settling first leaves the newer one shared, and restores nothing it listed.
  beforeRemoval.resolve([{ pairedEnvironmentId: 'win', hosts: [view('win', 'Old')] }])
  expect(await sentBeforeRemoval).toEqual([])
  expect(catalog.refresh()).toBe(afterRepair)
  expect(list).toHaveBeenCalledTimes(2)

  afterRepairAnswer.resolve([{ pairedEnvironmentId: 'win', hosts: [view('win', 'Ubuntu')] }])
  expect((await afterRepair).map((host) => host.distro)).toEqual(['Ubuntu'])
})

it('keeps a re-paired machine’s hosts when a read from before its removal answers last', async () => {
  const beforeRemoval = Promise.withResolvers<RelayedWslHostMachine[]>()
  const reads = [
    beforeRemoval.promise,
    Promise.resolve([{ pairedEnvironmentId: 'win', hosts: [view('win', 'Ubuntu')] }])
  ]
  const catalog = new RelayedWslHostCatalog(
    () => reads.shift()!,
    () => {}
  )
  const sentBeforeRemoval = catalog.refresh()
  catalog.forget('win')
  expect((await catalog.refresh()).map((host) => host.distro)).toEqual(['Ubuntu'])

  // Its older answer lists nothing of the machine: it must not undo the newer read.
  beforeRemoval.resolve([])
  expect((await sentBeforeRemoval).map((host) => host.distro)).toEqual(['Ubuntu'])
})

it.each<{ answer: string; machines: RelayedWslHostMachine[] }>([
  { answer: 'a failed read', machines: [{ pairedEnvironmentId: 'win', hosts: null }] },
  {
    answer: 'its old hosts',
    machines: [{ pairedEnvironmentId: 'win', hosts: [view('win', 'Old')] }]
  },
  { answer: 'no machine', machines: [] }
])(
  'keeps a re-paired machine’s hosts when its own read from before the removal answers last with $answer',
  async ({ machines }) => {
    const beforeRemoval = Promise.withResolvers<RelayedWslHostMachine[]>()
    const reads = [
      beforeRemoval.promise,
      Promise.resolve([{ pairedEnvironmentId: 'win', hosts: [view('win', 'Ubuntu')] }])
    ]
    const list = vi.fn((_machineId?: string) => reads.shift()!)
    const published: string[][] = []
    const catalog = new RelayedWslHostCatalog(list, (views) =>
      published.push(views.map((host) => host.distro))
    )
    const sentBeforeRemoval = catalog.refresh('win')

    catalog.forget('win')
    // Paired again: an all-host load lists it.
    expect((await catalog.refresh()).map((host) => host.distro)).toEqual(['Ubuntu'])

    beforeRemoval.resolve(machines)
    expect((await sentBeforeRemoval).map((host) => host.distro)).toEqual(['Ubuntu'])
    expect(published.at(-1)).toEqual(['Ubuntu'])
  }
)

it('queues a re-paired machine’s fresh relist behind its read from before the removal', async () => {
  const beforeRemoval = Promise.withResolvers<RelayedWslHostMachine[]>()
  const reads = [
    beforeRemoval.promise,
    Promise.resolve([{ pairedEnvironmentId: 'win', hosts: [view('win', 'Ubuntu')] }])
  ]
  const list = vi.fn((_machineId?: string) => reads.shift()!)
  const published: string[][] = []
  const catalog = new RelayedWslHostCatalog(list, (views) =>
    published.push(views.map((host) => host.distro))
  )
  void catalog.refreshFresh('win')

  catalog.forget('win')
  const afterRepair = catalog.refreshFresh('win')
  // Never two of its own reads out at once: the new one waits for the old to settle.
  expect(list).toHaveBeenCalledTimes(1)

  beforeRemoval.resolve([{ pairedEnvironmentId: 'win', hosts: [view('win', 'Old')] }])
  expect((await afterRepair).map((host) => host.distro)).toEqual(['Ubuntu'])
  expect(list).toHaveBeenCalledTimes(2)
  expect(published.at(-1)).toEqual(['Ubuntu'])
})

it('forgets a removed machine’s lost contact along with its hosts', () => {
  markRelayedWslMachineUnverified('removed-pc')
  forgetRelayedWslMachines(['removed-pc'])
  expect(isRelayedWslMachineUnverified('removed-pc')).toBe(false)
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
