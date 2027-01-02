import { expect, it } from 'vitest'
import {
  runtimeEnvironmentStatusFromSnapshot,
  runtimeHostStatusFailure,
  type RuntimeEnvironmentStatus,
  type RuntimeHostStatusResponse
} from '#shared/remote-runtime/host-status/runtime-host-status'
import { RuntimeHostStatusOwner } from '#shared/remote-runtime/host-status/runtime-host-status-owner'
import type { AppState } from '@/store/types'
import { agentMenuContextKeys, readAgentMenuLaunchFacts } from './agent-menu-launch-facts'

const environmentId = 'paired-host'
const workspace = { kind: 'floating', runtimeEnvironmentId: environmentId } as const
const verified = {
  ok: true,
  id: 'status',
  _meta: { runtimeId: 'server-run' },
  result: {
    runtimeId: 'server-run',
    graphStatus: 'ready',
    rendererGraphEpoch: 0,
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    hostPlatform: 'linux',
    capabilities: []
  }
} satisfies RuntimeHostStatusResponse

// #102096: failed dials moved the key, so an open menu kept reading again and froze the window.
it.each(['ready before verified', 'verified before ready'] as const)(
  'keeps the open menu acquisition stable during failed dials with %s',
  async (order) => {
    const keys: string[] = []
    let previous: RuntimeEnvironmentStatus | undefined
    const owner = new RuntimeHostStatusOwner({
      environmentId,
      pairingRevision: 1,
      request: async () => runtimeHostStatusFailure('remote_runtime_unavailable', 'offline'),
      verified: () => true,
      publish: (snapshot) => {
        const entry = runtimeEnvironmentStatusFromSnapshot(snapshot)
        entry.hostContactEpoch =
          (previous?.hostContactEpoch ?? 0) + (previous?.status === null && entry.status ? 1 : 0)
        previous = entry
        const facts = readAgentMenuLaunchFacts(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a floating workspace names its host, so no app state is read.
          {} as AppState,
          new Map([[environmentId, entry]]),
          workspace
        )
        keys.push(agentMenuContextKeys(workspace, undefined, facts).acquisitionKey)
      }
    })

    try {
      if (order === 'ready before verified') {
        owner.connectionChanged('ready')
      }
      owner.acceptVerified(verified)
      owner.connectionChanged('disconnected')
      const offlineKey = keys.at(-1)
      const firstDial = keys.length
      for (let dial = 0; dial < 50; dial++) {
        owner.connectionChanged('connecting')
        owner.connectionChanged('disconnected')
      }
      const dialKeys = new Set(keys.slice(firstDial))

      owner.connectionChanged('ready')
      owner.acceptVerified(verified)
      expect(dialKeys).toEqual(new Set([offlineKey]))
      if (order === 'ready before verified') {
        expect(keys.at(-1)).not.toBe(offlineKey)
      }
    } finally {
      owner.dispose()
    }
  }
)
