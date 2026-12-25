import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WslHostDistro } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslOrcadConnectionStatus } from '../orcad/wsl-orcad-connection-status'
import type { WslHostConnector, WslHostServiceDependencies } from './wsl-host-connector-contract'
import type * as Conflict from './wsl-host-ssh-orcad-conflict'

const sharing = vi.hoisted((): { refuse: boolean } => ({ refuse: false }))
// The paired-server lookup is faked whole: the real one reads the environment store, whose worker
// entry is a built .js file the plain node test pool can't load, so its failure would end the Add.
vi.mock('./wsl-host-ssh-orcad-conflict', async (importOriginal) => ({
  ...(await importOriginal<typeof Conflict>()),
  wslHostSshManagedRefusal: async (
    distro: string,
    _userDataPath: string,
    readPublicKey: (distro: string) => Promise<string | null>
  ) => {
    await readPublicKey(distro)
    return sharing.refuse
      ? { ok: false, kind: 'ssh-managed', message: `${distro} is managed over SSH` }
      : null
  }
}))

const { registerWslHost } = await import('./wsl-host-registration')

afterEach(() => {
  sharing.refuse = false
})

type Harness = {
  calls: string[]
  progress: WslOrcadConnectionStatus[]
  connectOptions: unknown[]
  add: (args?: {
    startIfStopped?: boolean
    setAsideLeftovers?: boolean
  }) => ReturnType<typeof registerWslHost>
}

function harness(state: WslHostDistro['state'], options: { startFails?: boolean } = {}): Harness {
  const calls: string[] = []
  const progress: WslOrcadConnectionStatus[] = []
  const connectOptions: unknown[] = []
  const unused = async (): Promise<never> => {
    throw new Error('not used by Add')
  }
  const connector: WslHostConnector = {
    listDistros: async () => [{ name: 'Ubuntu', state, version: 2, id: 'guid-1' }],
    startForAdd: async () => {
      calls.push('startForAdd')
      if (options.startFails) {
        throw new Error('WSL distro Ubuntu did not start within 60000 ms')
      }
    },
    readOrcadPublicKey: async () => {
      calls.push('readOrcadPublicKey')
      return null
    },
    // Ends the Add after the steps under test; the connect is covered elsewhere.
    connect: async (_distro, options) => {
      calls.push('connect')
      connectOptions.push(options)
      throw new Error('connect not under test')
    },
    get: () => null,
    isReachable: unused,
    reachability: unused,
    isConnecting: () => false,
    isSettling: () => false,
    resolveDistroName: unused,
    stopServer: unused,
    disconnect: async () => void calls.push('disconnect'),
    releaseHolder: async () => void calls.push('releaseHolder'),
    adoptHolders: async () => {},
    dispose: async () => {}
  }
  const deps: WslHostServiceDependencies = {
    // Never read: the lookup is faked and the connect ends the Add before anything is saved.
    userDataPath: () => '/nonexistent/orca-user-data',
    isEnabled: () => true,
    hasServerFiles: () => true,
    publish: () => {},
    publishAddProgress: (_distro, status) => void progress.push(status),
    pairingChanged: () => {},
    ready: () => {},
    removed: () => {}
  }
  return {
    calls,
    progress,
    connectOptions,
    add: (args = {}) =>
      registerWslHost(
        {
          deps,
          wsl: () => connector,
          disableGeneration: () => 0,
          recordForDistro: () => null,
          recordForEnvironment: () => null,
          setReady: () => {}
        },
        { distro: 'Ubuntu', ...args }
      )
  }
}

describe('adding a WSL host whose distro is stopped', () => {
  it('boots the distro under the holder before the 30 s key read, and says so', async () => {
    const h = harness('stopped')
    await h.add({ startIfStopped: true })
    expect(h.calls.slice(0, 3)).toEqual(['startForAdd', 'readOrcadPublicKey', 'connect'])
    expect(h.progress[0]).toMatchObject({ state: 'connecting', addStage: 'starting-distro' })
  })

  it('boots an unconfirmed distro the same way', async () => {
    const h = harness('unverifiable')
    await h.add({ startIfStopped: true })
    expect(h.calls[0]).toBe('startForAdd')
  })

  it('reads a running distro directly, with no boot step', async () => {
    const h = harness('running')
    await h.add()
    expect(h.calls).not.toContain('startForAdd')
    expect(h.progress).toEqual([])
  })

  it('reports a failed boot and releases the holder, without an in-distro read', async () => {
    const h = harness('stopped', { startFails: true })
    const result = await h.add({ startIfStopped: true })
    expect(result).toMatchObject({
      ok: false,
      kind: 'failed',
      message: expect.stringMatching(/did not start/)
    })
    expect(h.calls).not.toContain('readOrcadPublicKey')
    expect(h.calls).toContain('releaseHolder')
  })

  it('releases the holder it took when a paired server already owns the distro', async () => {
    sharing.refuse = true
    const h = harness('stopped')
    const result = await h.add({ startIfStopped: true })
    expect(result).toMatchObject({ ok: false, kind: 'ssh-managed' })
    expect(h.calls).toEqual(['startForAdd', 'readOrcadPublicKey', 'disconnect', 'releaseHolder'])
  })
})

it.each([
  ['a confirmed click', true, true],
  ['no flag', undefined, undefined],
  ['a truthy value that is not true', 'true', undefined]
])('adds with set-aside only for true: %s', async (_label, sent, passed) => {
  const h = harness('running')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the request crosses from the renderer unchecked
  await h.add({ setAsideLeftovers: sent as boolean | undefined })
  expect(h.connectOptions).toEqual([passed ? { setAsideLeftovers: true } : {}])
})
