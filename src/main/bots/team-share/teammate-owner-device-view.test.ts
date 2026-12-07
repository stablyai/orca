// The owner's own paired computer viewing a teammate's workspace: its connection names the agent and
// the person (`teammateView` with `botId`), and each call runs as the host window's view of that
// workspace does, on a device of its own. Through the host's real socket handler, dispatcher, runtime
// and store; no one's screen or selected tab moves.
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import type { AuthenticatedMobileSocket } from '../../runtime/rpc/mobile/mobile-socket-wiring'
import { devicePrincipalOf } from '../../runtime/rpc/server/pairing/device-principal'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../shared/remote-runtime/remote-runtime-client-capabilities'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { structuredAgentSessionCreateParams } from '../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { root } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { ownersSide } from './teammate-browser-pages.test-support'
import { startTerminalsOnTheHost } from './teammate-terminals.test-support'
import { O, rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'
import { peerViewEnded } from './teammate-peer-view-request'

withTeamSharingOn()
afterEach(settleTeammateRig)

type Rig = Awaited<ReturnType<typeof rig>>

const Response = z.looseObject({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.string().optional() }).optional()
})
const Frame = z.looseObject({
  worktree: z.string(),
  tabs: z.array(z.looseObject({ id: z.string(), sessionId: z.string().optional() }))
})
const Created = z.object({ tab: z.looseObject({ id: z.string(), parentTabId: z.string() }) })

/** The owner's laptop, paired to the host, signed in on its socket handler naming `viewed`. */
function ownersLaptopViews(r: Rig, viewed: string = TEAMMATE.accountId) {
  const devices = r.runtime.botShareDevices
  const server = new OrcaRuntimeRpcServer({
    runtime: r.runtime,
    // Under the rig's root so its per-test cleanup removes it.
    userDataPath: mkdtempSync(join(root, 'teammate-owner-device-view-'))
  })
  server['loadPairingIdentity']()
  r.runtime.botShareDevices = devices
  const row = server['deviceRegistry']!.addDevice('Owner laptop', 'runtime')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields of a signed-in socket.
  const socket = {
    connectionId: `socket-${row.deviceId}`,
    device: {
      ...devicePrincipalOf(row),
      deviceToken: row.token,
      teammateView: { accountId: viewed, botId: TEAMMATE.botId }
    },
    transcriptHashB64: null,
    clientCapabilities: remoteRuntimeClientCapabilities(
      ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
    ),
    transport: { transport: 'direct' }
  } as unknown as AuthenticatedMobileSocket
  const call = async (method: string, params?: unknown) => {
    const replies: unknown[] = []
    await server['handleWebSocketMessage'](
      JSON.stringify({ id: `${method}-${randomUUID()}`, method, params }),
      (reply: string) => void replies.push(JSON.parse(reply)),
      () => true,
      undefined,
      undefined,
      null,
      socket
    )
    return Response.parse(replies.at(-1))
  }
  const ok = async (method: string, params?: unknown) => {
    const answer = await call(method, params)
    expect(answer, `${method} ${JSON.stringify(answer)}`).toMatchObject({ ok: true })
    return answer.result
  }
  const K = personWorkspaceKey({
    folderWorkspaceId: r.runtime.bots.list()[0]!.folderWorkspaceId,
    botId: TEAMMATE.botId,
    accountId: viewed
  })
  return { call, ok, K, worktree: `id:${K}`, socket, server }
}

it('lets the owner’s paired laptop act in a teammate’s workspace as his window’s view does, no one’s screen moving', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  await r.reveal('owner-desk', O)
  await chatTabCommandsSettled()
  // Mate's computer shows a tab the owner opened in their list.
  await r.call('owner-desk', 'session.tabs.createTerminal', {
    worktree: `id:${r.workspace}`,
    person: { accountId: TEAMMATE.accountId }
  })
  await chatTabCommandsSettled()
  const matesShown = (await r.list('mate-desk')).activeTabId
  expect(matesShown).not.toBeNull()
  const owners = await ownersSide(r)
  const view = ownersLaptopViews(r)

  // Mate's list, keyed as the laptop's window keys it.
  expect(
    Frame.parse(await view.ok('session.tabs.list', { worktree: view.worktree })).worktree
  ).toBe(view.K)
  const terminal = Created.parse(
    await view.ok('session.tabs.createTerminal', { worktree: view.worktree })
  )
  const sessionId = randomUUID()
  await view.ok(
    'agentSession.create',
    structuredAgentSessionCreateParams({
      sessionId,
      worktree: view.worktree,
      agent: 'codex',
      randomUuid: randomUUID
    })
  )
  await chatTabCommandsSettled()
  // Both land in Mate's list; the chat is the owner's, as one his window starts there is.
  const mates = await r.list('mate-desk')
  expect(mates.tabs.some((tab) => tab.id === terminal.tab.id)).toBe(true)
  expect(r.runtime.chatTabPerson(sessionId)).toBe('teammate:bot-1:usr_mate')
  expect(r.runtime.getOrchestrationDb().getBotConversationActsFor(sessionId)).toMatchObject({
    listHolder: 'teammate:bot-1:usr_mate'
  })
  // No one's screen moved: Mate's selection, the host's window, list, picks and page.
  expect(mates.activeTabId).toBe(matesShown)
  expect(await ownersSide(r)).toBe(owners)
})

it('refuses the laptop’s view while sharing is off, of a share not accepted, and ends it with its share', async () => {
  const r = await rig()
  const view = ownersLaptopViews(r)
  await view.ok('session.tabs.list', { worktree: view.worktree })

  delete process.env.ORCA_TEST_TEAM_SHARING
  expect(await view.call('session.tabs.list', { worktree: view.worktree })).toMatchObject({
    ok: false,
    error: { code: 'forbidden' }
  })
  process.env.ORCA_TEST_TEAM_SHARING = '1'

  // Someone the agent isn't shared with.
  const stranger = ownersLaptopViews(r, 'usr_stranger')
  expect(await stranger.call('session.tabs.list', { worktree: stranger.worktree })).toMatchObject({
    ok: false
  })

  const bot = r.runtime.bots.list()[0]!
  const ended = bot.shares?.filter(
    (share) => share.kind !== 'account' || share.accountId !== TEAMMATE.accountId
  )
  expect(peerViewEnded(view.socket.device, [{ ...bot, shares: ended }])).toBe(true)
  expect(peerViewEnded(view.socket.device, [bot])).toBe(false)
})

it('names the laptop’s view by the laptop, and forgets its picks when its socket closes', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  const view = ownersLaptopViews(r)
  const terminal = Created.parse(
    await view.ok('session.tabs.createTerminal', { worktree: view.worktree })
  )
  await view.ok('session.tabs.activate', {
    worktree: view.worktree,
    tabId: terminal.tab.parentTabId,
    navigation: 'caller'
  })
  const clients = () => [...r.runtime['clientSessionTabSelections']['statesByClient'].keys()]
  const viewDevice = clients().find((client) => client.startsWith('peer-view:'))
  expect(viewDevice).toBeDefined()
  expect(view.server.pairedDeviceName(viewDevice!)).toBe('Owner laptop')
  const { forgetPeerViewPicks } = await import('./teammate-peer-view-request')
  forgetPeerViewPicks(r.runtime, view.socket.device)
  await vi.waitFor(() =>
    expect(clients().some((client) => client.startsWith('peer-view:'))).toBe(false)
  )
})
