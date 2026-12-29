import { describe, expect, it, vi } from 'vitest'
import type {
  RelayedWslHostMachine,
  RelayedWslHostView
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { RelayedWslHostCatalog } from './relayed-wsl-host-catalog'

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
