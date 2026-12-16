// A WSL host stopped between a link's prepare and the grant sync's own status read refuses that
// read in the phone's wording: the sync is one per host, shared by every client's open. Each open
// rewords it for its client, so a paired desktop client is never told "on your computer".
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { PAIRING_OFFER_VERSION } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { DelegatedPhoneGrantCache } from './delegated-phone-grant-cache'
import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import type { RelayLink } from './mobile-desktop-relay-link'
import { RelayedPhoneServers } from './relayed-phone-servers'
import { RuntimeClientHostWatch } from './runtime-client-host-watch'

vi.mock('../../ipc/runtime-environments/status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: () => {}
}))

const { wslHostPhoneRefusal } = await import('../../wsl/host-lifecycle/wsl-host-phone-reach')

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => removeTreeSync(dir)))

const host: MobileDesktopRelayHost = {
  environmentId: 'wsl-ubuntu',
  fence: 'fence',
  pairing: {
    v: PAIRING_OFFER_VERSION,
    endpoint: 'ws://127.0.0.1:1',
    deviceToken: 't',
    publicKeyB64: 'k'
  }
}

const ON_PHONE =
  'The WSL host Ubuntu is stopped. To start it, click Start or open a new terminal in one of its projects on your computer.'
const ON_DESKTOP =
  'The WSL host Ubuntu is stopped. To start it, click Start or open a new terminal in one of its projects on the computer it runs on.'

async function openRefusal(delegatedScope?: 'runtime'): Promise<unknown> {
  const userData = mkdtempSync(join(tmpdir(), 'orca-sync-refusal-'))
  dirs.push(userData)
  const hosts: MobileDesktopRelayHosts = {
    list: () => ({
      environments: [],
      statusByEnvironmentId: new Map(),
      sshTargetLabels: new Map(),
      sshConnectionStates: new Map()
    }),
    isOwnWslHost: async () => true,
    resolve: async () => host,
    // The sync's own status read, made with no audience: the gate words it for a phone.
    call: async () => {
      throw wslHostPhoneRefusal('stopped', 'Ubuntu')
    },
    hostsBrowserPage: () => false,
    onEnvironmentRetired: () => () => {},
    onStatusChanged: () => () => {},
    watchChanges: () => ({ close: () => {}, current: () => false })
  }
  const cache = new DelegatedPhoneGrantCache(
    hosts,
    () => [{ phoneKey: 'device-1', name: 'Device' }],
    new RelayedPhoneServers(userData)
  )
  const watch = new RuntimeClientHostWatch({ hosts }, new Map(), cache, () => {})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: grantForOpen reads only the phone and setup.
  const link = {
    environmentId: host.environmentId,
    phone: { connectionId: 'c1', deviceId: 'device-1', delegatedScope },
    setup: { within: <T>(promise: Promise<T>) => promise }
  } as unknown as RelayLink
  return watch
    .grantForOpen(link, host, () => true)
    .then(
      () => null,
      (error: Error) => error.message
    )
}

describe('a grant sync refused by a WSL host that stopped after the link prepared it', () => {
  it('keeps the phone’s wording', async () => {
    expect(await openRefusal()).toBe(ON_PHONE)
  })

  it('words it for a paired desktop client as the computer the host runs on', async () => {
    expect(await openRefusal('runtime')).toBe(ON_DESKTOP)
  })
})
