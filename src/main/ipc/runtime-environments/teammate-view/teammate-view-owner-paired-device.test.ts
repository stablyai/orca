// The owner's window on another computer of his, paired to the agent's host, viewing a teammate's
// workspace: the window binds the view to that paired server, and main reaches it over a connection
// of its own whose auth names the view. Through the client's real IPC handlers, pairing store and E2EE
// handshake, and the host's real socket server and runtime; no one's screen or selected tab moves.
import '../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  registerRuntimeEnvironmentConnectivityHandlers,
  registerRuntimeEnvironmentPassiveHandlers
} from '../connectivity/runtime-environment-connectivity-handlers'
import { closeRemoteRuntimeRequestConnection } from '../connections/runtime-environment-request-connections'
import { setTeammateViewHost } from './teammate-view-channel'
import { addEnvironmentFromPairingCode } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { OrcaRuntimeRpcServer } from '../../../runtime/rpc/server/runtime-rpc'
import {
  rig,
  settleTeammateRig,
  TEAMMATE
} from '../../../bots/team-share/teammate-tabs.test-support'
import { ownersSide } from '../../../bots/team-share/teammate-browser-pages.test-support'
import { startTerminalsOnTheHost } from '../../../bots/team-share/teammate-terminals.test-support'
import { chatTabCommandsSettled } from '../../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { withTeamSharingOn } from '../../../bots/team-share/team-sharing-switch.test-fixture'

withTeamSharingOn()

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
    on: () => {},
    removeAllListeners: () => {}
  },
  BrowserWindow: { fromWebContents: () => null }
}))

const Response = z.looseObject({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.string().optional() }).optional()
})
const Created = z.object({ tab: z.looseObject({ id: z.string() }) })

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  setTeammateViewHost(null)
  await settleTeammateRig()
})

/** What the owner sees, but the sender rows' revision: any publication on the host restamps even
 *  an empty scope's, and a new paired desktop's signing in publishes. The rows are compared. */
async function ownersScreen(r: Awaited<ReturnType<typeof rig>>): Promise<string> {
  return (await ownersSide(r)).replace(/\\"revision\\":\d+/g, '')
}

/** The rig's host serving paired devices, and the owner's other computer paired to it. */
async function ownersOtherComputer(r: Awaited<ReturnType<typeof rig>>) {
  const serverDataPath = mkdtempSync(join(tmpdir(), 'owner-paired-view-server-'))
  const clientDataPath = mkdtempSync(join(tmpdir(), 'owner-paired-view-client-'))
  const devices = r.runtime.botShareDevices
  const server = new OrcaRuntimeRpcServer({
    runtime: r.runtime,
    userDataPath: serverDataPath,
    enableWebSocket: true,
    wsPort: 0
  })
  await server.start()
  r.runtime.botShareDevices = devices
  cleanups.push(async () => {
    await server.stop().catch(() => {})
    rmSync(serverDataPath, { recursive: true, force: true })
    rmSync(clientDataPath, { recursive: true, force: true })
  })
  const offer = server.createPairingOffer({
    address: '127.0.0.1',
    scope: 'runtime',
    name: 'Laptop'
  })
  if (!offer.available) {
    throw new Error('WebSocket pairing unavailable')
  }
  const environment = await addEnvironmentFromPairingCode(clientDataPath, {
    name: 'Desk',
    pairingCode: offer.pairingUrl
  })
  registerRuntimeEnvironmentConnectivityHandlers({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bind and call do not read store.
    store: {} as never,
    getUserDataPath: () => clientDataPath,
    invalidateTransport: () => {}
  })
  registerRuntimeEnvironmentPassiveHandlers(() => clientDataPath)
  const event = { sender: { id: 1, isDestroyed: () => false }, senderFrame: null }
  const K = personWorkspaceKey({ folderWorkspaceId: r.folderId, ...TEAMMATE })
  const selector = teammateViewOwner(K)
  cleanups.push(() => closeRemoteRuntimeRequestConnection(selector))
  return {
    K,
    selector,
    bind: () =>
      handlers.get('runtimeEnvironments:bindTeammateView')!(event, {
        view: K,
        environmentId: environment.id
      }),
    call: async (method: string, params: unknown) =>
      Response.parse(
        await handlers.get('runtimeEnvironments:call')!(event, { selector, method, params })
      )
  }
}

it('lets the owner’s other paired computer act in a teammate’s workspace, no one’s screen moving', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  // Mate's computer shows a tab the owner opened in their list.
  await r.call('owner-desk', 'session.tabs.createTerminal', {
    worktree: `id:${r.workspace}`,
    person: { accountId: TEAMMATE.accountId }
  })
  await chatTabCommandsSettled()
  const laptop = await ownersOtherComputer(r)
  await laptop.bind()
  // Mate's list, keyed as the laptop's window keys it (its signing in is no one's screen moving).
  const listed = await laptop.call('session.tabs.list', { worktree: `id:${laptop.K}` })
  expect(listed.result).toMatchObject({ worktree: laptop.K })
  const matesShown = (await r.list('mate-desk')).activeTabId
  expect(matesShown).not.toBeNull()
  const owners = await ownersScreen(r)

  const created = await laptop.call('session.tabs.createTerminal', { worktree: `id:${laptop.K}` })
  expect(created, JSON.stringify(created)).toMatchObject({ ok: true })
  const tab = Created.parse(created.result).tab
  await chatTabCommandsSettled()

  const mates = await r.list('mate-desk')
  expect(mates.tabs.some((entry) => entry.id === tab.id)).toBe(true)
  expect(mates.activeTabId).toBe(matesShown)
  expect(await ownersScreen(r)).toBe(owners)
})
