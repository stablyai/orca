// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { followSharedHostsInRepoCatalog } from '@/store/repos/shared-host-repo-catalog'
import type {
  SharedBotHostsState,
  SharedBotHostView
} from '../../../../../shared/bots/shared-with-me/shared-bot-hosts'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import type { KnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'

const PAIRED = 'paired-server'
const SHARED = 'shared-agent-host'
const GONE = 'removed-server'
const RELAYED = 'relayed-wsl:paired-server:wsl%3AUbuntu'

const PAIRED_ENVIRONMENT: KnownRuntimeEnvironment = {
  id: PAIRED,
  name: 'Server',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: null,
  endpoints: [],
  preferredEndpointId: ''
}

const CLOSED_AT = 1_796_090_860_000

const intent = (worktreeId: string) => [{ hostTabIds: ['tab-1'], worktreeId, closedAt: CLOSED_AT }]

/** Startup hydration of tabs this window closed while each host was away. */
function hydrateCloses() {
  useAppStore.setState({
    runtimeEnvironmentCatalogHydrated: true,
    runtimeEnvironments: [PAIRED_ENVIRONMENT]
  })
  useAppStore.getState().hydrateWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    pairedTerminalTabCloseIntentsByEnvironment: {
      [PAIRED]: intent('folder:a'),
      [SHARED]: intent('folder:b'),
      [GONE]: intent('folder:c')
    }
  })
  return heldCloses()
}

const heldCloses = () =>
  Object.keys(useAppStore.getState().pairedTerminalTabCloseIntentsByEnvironment).sort()

/** Main's paired-server list arriving after hydration, as it does at startup and on every change. */
function pairedServersListed(): string[] {
  useAppStore.getState().setRuntimeEnvironments([PAIRED_ENVIRONMENT])
  return heldCloses()
}

let uninstall: () => void = () => {}
let sharedChanged: (state: SharedBotHostsState) => void = () => {}

async function listShared(answer: Promise<unknown>): Promise<void> {
  vi.stubGlobal('api', {
    ...window.api,
    sharedBotHosts: {
      list: vi.fn(() => answer),
      onChanged: vi.fn((listener: (state: SharedBotHostsState) => void) => {
        sharedChanged = listener
        return () => {}
      })
    }
  })
  uninstall = installSharedBotHostCatalog(followSharedHostsInRepoCatalog(useAppStore))
  await answer.catch(() => {})
  await Promise.resolve()
}

afterEach(() => {
  uninstall()
  uninstall = () => {}
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

describe("a relayed WSL host's held closes", () => {
  const paired = (pairingRevision: number, hostKeyFingerprint: string) => ({
    ...PAIRED_ENVIRONMENT,
    pairingRevision,
    hostKeyFingerprint
  })

  async function hydrateRelayedClose() {
    await listShared(Promise.resolve({ hosts: [], sharing: true, requests: [] }))
    useAppStore.setState({
      runtimeEnvironmentCatalogHydrated: true,
      runtimeEnvironments: [paired(1, 'key-a')]
    })
    useAppStore.getState().hydrateWorkspaceSession({
      ...getDefaultWorkspaceSession(),
      pairedTerminalTabCloseIntentsByEnvironment: { [RELAYED]: intent('folder:a') }
    })
  }

  it('stay through a restart and a new pairing with the same computer', async () => {
    await hydrateRelayedClose()
    expect(heldCloses()).toEqual([RELAYED])

    useAppStore.getState().setRuntimeEnvironments([paired(1, 'key-a')])
    expect(heldCloses()).toEqual([RELAYED])
    useAppStore.getState().setRuntimeEnvironments([paired(2, 'key-a')])
    expect(heldCloses()).toEqual([RELAYED])
  })

  it.each([
    ['is removed', []],
    ['is replaced by another one', [paired(2, 'key-b')]]
  ])('go when their computer %s', async (_label, next) => {
    await hydrateRelayedClose()

    useAppStore.getState().setRuntimeEnvironments(next)

    expect(heldCloses()).toEqual([])
  })
})

describe('close intents kept across a restart', () => {
  it("keeps a shared agent's host's closes, like a paired server's", async () => {
    const hosts: SharedBotHostView[] = [
      {
        environmentId: SHARED,
        shareId: 'share-1',
        botId: 'bot-1',
        botName: 'Builder',
        ownerName: 'Owner',
        link: 'live',
        holds: true,
        held: []
      }
    ]
    await listShared(Promise.resolve({ hosts, sharing: true, requests: [] }))

    expect(hydrateCloses()).toEqual([PAIRED, SHARED])
    expect(pairedServersListed()).toEqual([PAIRED, SHARED])
    // The share ends: its closes can never be sent.
    sharedChanged({ hosts: [], sharing: true, requests: [] })
    expect(heldCloses()).toEqual([PAIRED])
  })

  it('drops none before the shared agents are listed', async () => {
    await listShared(Promise.reject(new Error('main not ready')))

    expect(hydrateCloses()).toEqual([PAIRED, GONE, SHARED])
    expect(pairedServersListed()).toEqual([PAIRED, GONE, SHARED])
  })
})
