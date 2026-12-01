// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { SharedBotHostView } from '../../../../../shared/bots/shared-bot-hosts'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import type { KnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'

const PAIRED = 'paired-server'
const SHARED = 'shared-agent-host'
const GONE = 'removed-server'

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

const intent = (worktreeId: string) => [{ hostTabIds: ['tab-1'], worktreeId, closedAt: Date.now() }]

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
  return Object.keys(useAppStore.getState().pairedTerminalTabCloseIntentsByEnvironment).sort()
}

let uninstall: () => void = () => {}

async function listShared(answer: Promise<unknown>): Promise<void> {
  vi.stubGlobal('api', {
    ...window.api,
    sharedBotHosts: { list: vi.fn(() => answer), onChanged: vi.fn(() => () => {}) }
  })
  uninstall = installSharedBotHostCatalog()
  await answer.catch(() => {})
  await Promise.resolve()
}

afterEach(() => {
  uninstall()
  uninstall = () => {}
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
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
  })

  it('drops none before the shared agents are listed', async () => {
    await listShared(Promise.reject(new Error('main not ready')))

    expect(hydrateCloses()).toEqual([PAIRED, GONE, SHARED])
  })
})
