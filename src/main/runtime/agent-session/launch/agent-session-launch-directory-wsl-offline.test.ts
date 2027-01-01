import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  MOVED_REPO_PATH,
  MOVED_REPO_WORKTREE_ID,
  loadNoWslMoves,
  seedRecordedWslMove
} from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { HOST_TEST_SESSION as SESSION } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots
} from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import {
  installProviderRelayRoute,
  providerRelayRunLiveness,
  registerReattachableProviderRelayAgent
} from '../../../provider-relay/app-provider-relays'
import {
  INSTANCE,
  SESSION as KEPT_SESSION,
  chat,
  daemon,
  relay,
  relayed
} from '../../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import { resolveAgentSessionLaunchDirectory } from './agent-session-launch-directory'

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const onWindows = () => Object.defineProperty(process, 'platform', { value: 'win32' })
const deps = {
  store: { pinLaunchDirectory: vi.fn() },
  resolveWorkspacePath: async () => MOVED_REPO_PATH
}
let rig: QueuedMessageTestRig | undefined
let clearMoves = () => {}

beforeEach(() => {
  clearMoves = loadNoWslMoves()
  setWslBridgeOfflineProjectRoots(() => [MOVED_REPO_PATH])
})
afterEach(async () => {
  Object.defineProperty(process, 'platform', platform)
  resetWslBridgeOfflineForTests()
  installProviderRelayRoute(null)
  await rig?.dispose()
  rig = undefined
  clearMoves()
})

it('refuses a chat start in an offline WSL project, except for a moved chat', async () => {
  const location = { workspaceId: MOVED_REPO_WORKTREE_ID }
  const start = (at: object = location) =>
    resolveAgentSessionLaunchDirectory(
      deps,
      agentSessionRecordFixture({ sessionId: 'chat', location: at })
    )
  await expect(start()).resolves.toBe(MOVED_REPO_PATH)

  onWindows()
  noteWslBridgeOffline(true)
  await expect(start()).rejects.toMatchObject({
    reason: 'launchPreparationFailed',
    cause: { code: 'WSL_BRIDGE_OFFLINE', distro: 'Ubuntu' }
  })
  await expect(start({ ...location, executionHostId: 'runtime:wsl-ubuntu' })).resolves.toBe(
    MOVED_REPO_PATH
  )

  const pinned = { sessionId: 'chat', location, launchDirectory: MOVED_REPO_PATH }
  await expect(
    resolveAgentSessionLaunchDirectory(deps, agentSessionRecordFixture(pinned))
  ).rejects.toMatchObject({ cause: { code: 'WSL_BRIDGE_OFFLINE' } })

  clearMoves = (await seedRecordedWslMove()).cleanup
  await expect(start()).resolves.toBe(MOVED_REPO_PATH)
})

it('reattaches an agent kept over the restart offline, and refuses once it ended', async () => {
  let kept = [relay('r-1')]
  registerReattachableProviderRelayAgent('codex-test', { provider: 'codex' })
  const client = daemon(INSTANCE, () => kept)
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [client],
    appVersion: 'test',
    idleStopMs: () => null
  })
  const start = () =>
    resolveAgentSessionLaunchDirectory(deps, {
      ...agentSessionRecordFixture({
        sessionId: KEPT_SESSION,
        provider: 'codex',
        location: { workspaceId: MOVED_REPO_WORKTREE_ID }
      }),
      lastRunPlacement: relayed(1, 1)
    })
  onWindows()
  noteWslBridgeOffline(true)
  await expect(start()).resolves.toBe(MOVED_REPO_PATH)

  kept = [relay('r-1', { code: 0, signal: null })]
  await providerRelayRunLiveness(chat(relayed(1, 1)), { fresh: true })
  await expect(start()).rejects.toMatchObject({ cause: { code: 'WSL_BRIDGE_OFFLINE' } })
})

it('hands back a message whose chat could not start offline, and sends it once it can', async () => {
  let atWorkspace = false
  const current = await createQueuedMessageTestRig({
    restartable: true,
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        if (atWorkspace) {
          await resolveAgentSessionLaunchDirectory(
            deps,
            agentSessionRecordFixture({
              sessionId: SESSION,
              location: { workspaceId: MOVED_REPO_WORKTREE_ID }
            })
          )
        }
        return adapter.acquire(input)
      }
    })
  })
  rig = current
  const fence = () => current.store.getRecord(SESSION)!.lease.runtimeFence
  const cards = async () => {
    const history = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    return history.ok ? (history.page.queuedMessages ?? []) : []
  }
  const { lifetime } = current.host.collaboratorsForTests()
  await current.host.serialize(SESSION, () =>
    lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
  )
  atWorkspace = true
  onWindows()
  noteWslBridgeOffline(true)

  await current.send('keep me', undefined, { fence: fence() }).result
  await vi.waitFor(async () =>
    expect(await cards()).toMatchObject([
      {
        body: { blocks: [{ type: 'text', text: 'keep me' }] },
        state: 'returned',
        returnedReason:
          'Projects in Ubuntu opened from Windows are offline. Move them to the Ubuntu host, or remove them from Orca. If Ubuntu uses WSL 1, convert it first: wsl --set-version Ubuntu 2',
        returnedRejection: { wslOffline: { distro: 'Ubuntu' } }
      }
    ])
  )
  expect(current.dispatch).not.toHaveBeenCalled()

  clearMoves = (await seedRecordedWslMove()).cleanup
  const [card] = await cards()
  await current.sendNow(card.messageId)
  await vi.waitFor(() => expect(current.dispatch).toHaveBeenCalledTimes(1))
  expect(current.dispatch.mock.calls[0]![0].body.blocks).toEqual([
    { type: 'text', text: 'keep me' }
  ])
})
