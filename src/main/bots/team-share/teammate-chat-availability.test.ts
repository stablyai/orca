// A teammate's + menu learns which chat agents the host can run, as the owner's does: from the
// teammate's paired client and from the owner's teammate view. Through the real dispatcher, runtime and
// view channel; the host's agent probe is the only stand-in.
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  openTeammateViewStream,
  setTeammateViewHost
} from '../../ipc/runtime-environments/teammate-view/teammate-view-channel'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../runtime/rpc/methods/eager-rpc-method-registry'
import {
  AGENT_SESSION_AVAILABILITY_METHOD,
  type AgentSessionAgentAvailability
} from '../../../shared/agent-session/agent-discovery/agent-session-agent-availability'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import type { Rig } from './teammate-terminals.test-support'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'

withTeamSharingOn()

afterEach(async () => {
  setTeammateViewHost(null)
  vi.restoreAllMocks()
  await settleTeammateRig()
})

const HOST_AGENTS: AgentSessionAgentAvailability[] = [
  { agent: 'claude', state: 'available' },
  { agent: 'codex', state: 'unknown' }
]

function hostProbe(r: Rig): void {
  vi.spyOn(r.runtime, 'subscribeStructuredAgentAvailability').mockImplementation((read) => {
    read(HOST_AGENTS)
    return () => {}
  })
}

const Frame = z.looseObject({
  ok: z.literal(true),
  result: z.looseObject({ type: z.literal('availability'), agents: z.array(z.unknown()) })
})

it('streams the host’s chat agent availability to a teammate’s paired client', async () => {
  const r = await rig()
  hostProbe(r)
  const ownerReplies = r.stream('owner-desk', AGENT_SESSION_AVAILABILITY_METHOD, {})
  const mateReplies = r.stream('mate-desk', AGENT_SESSION_AVAILABILITY_METHOD, {})
  await vi.waitFor(() => expect(ownerReplies.length).toBeGreaterThan(0))
  await vi.waitFor(() => expect(mateReplies.length).toBeGreaterThan(0))
  expect(Frame.safeParse(mateReplies[0]).success, JSON.stringify(mateReplies[0])).toBe(true)
  // The same answer the owner's own window gets.
  expect(Frame.parse(mateReplies[0]).result).toEqual(Frame.parse(ownerReplies[0]).result)
})

it('streams the host’s chat agent availability to the owner’s teammate view', async () => {
  const r = await rig()
  hostProbe(r)
  setTeammateViewHost({
    runtime: r.runtime,
    dispatcher: new RpcDispatcher({ runtime: r.runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
  })
  const K = personWorkspaceKey({ folderWorkspaceId: r.home.slice('folder:'.length), ...TEAMMATE })
  const replies: unknown[] = []
  const stream = openTeammateViewStream(
    `teammate-view:${K}`,
    true,
    {
      id: 'availability-1',
      method: AGENT_SESSION_AVAILABILITY_METHOD,
      params: {},
      clientCapabilities: ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
    },
    { response: (response) => replies.push(response), binary: () => {}, ended: () => {} }
  )
  try {
    await vi.waitFor(() => expect(replies.length).toBeGreaterThan(0))
    expect(Frame.safeParse(replies[0]).success, JSON.stringify(replies[0])).toBe(true)
    expect(Frame.parse(replies[0]).result.agents).toEqual(HOST_AGENTS)
  } finally {
    stream?.close()
  }
})
