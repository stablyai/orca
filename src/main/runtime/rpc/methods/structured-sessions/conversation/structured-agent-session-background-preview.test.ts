import { describe, expect, it, vi } from 'vitest'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { beginRun, endRun } from '../../../../../bots/look-around/bot-look-around-state'
import {
  B as HOME,
  C as LOOK,
  authorityProfile,
  openAuthorityRuntime,
  physicalReload,
  savedIds,
  type AuthorityRig
} from '../../../../agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { DESKTOP_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import type { RpcContext, RpcResponse } from '../../../core'
import { RpcDispatcher } from '../../../dispatcher'
import { STRUCTURED_AGENT_SESSION_METHODS } from '../structured-agent-session'

const NORMAL_CLOSED = 'chat-normal-closed-0006'
const MOBILE_DEVICE_ID = 'phone-device-1'

const MOBILE_CLIENT: Pick<
  RpcContext,
  'caller' | 'clientKind' | 'pairedDeviceId' | 'clientCapabilities'
> = {
  caller: { kind: 'paired-device', deviceId: MOBILE_DEVICE_ID },
  clientKind: 'mobile',
  pairedDeviceId: MOBILE_DEVICE_ID,
  clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
}

const DESKTOP_CLIENT: Pick<RpcContext, 'caller' | 'clientCapabilities'> = {
  caller: DESKTOP_RPC_CALLER,
  clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
}

async function dispatch(
  rig: AuthorityRig,
  method: string,
  params: unknown,
  client: Parameters<RpcDispatcher['dispatchStreaming']>[2]
): Promise<RpcResponse> {
  const replies: RpcResponse[] = []
  const dispatcher = new RpcDispatcher({
    runtime: rig.runtime,
    methods: STRUCTURED_AGENT_SESSION_METHODS
  })
  await dispatcher.dispatchStreaming(
    { id: 'req-1', authToken: 'token', method, params },
    (raw) => replies.push(JSON.parse(raw)),
    client
  )
  const first = replies[0]
  if (!first) {
    throw new Error(`no reply for ${method}`)
  }
  return first
}

function hasTabless(response: RpcResponse): boolean {
  return (
    response.ok &&
    typeof response.result === 'object' &&
    response.result !== null &&
    'tabless' in response.result
  )
}

async function setupBotWithRunningLookAround() {
  const profile = await authorityProfile([HOME], {
    visible: [HOME],
    records: [HOME, LOOK, NORMAL_CLOSED],
    recordFields: {
      [LOOK]: { conversationName: 'Look around' },
      [NORMAL_CLOSED]: { conversationName: 'Previous chat' }
    }
  })
  const rig = await openAuthorityRuntime(profile)
  await rig.runtime.parts.chats.restoreStructuredAgentSessionTabs()
  await rig.host.tabs.setSessionTabVisibility(LOOK, false, undefined, { background: true })
  rig.runtime.parts.bots.lookAround.update('bot-1', (state) => ({
    state: beginRun(state, LOOK, 1_000),
    result: null
  }))
  return rig
}

async function desktopTabSessionIds(rig: AuthorityRig): Promise<string[]> {
  const listed = await rig.runtime.parts.tabs.listMobileSessionTabs(`id:${rig.workspace}`)
  return listed.tabs.flatMap((tab) => (tab.type === 'agent-session' ? [tab.sessionId] : []))
}

describe('agentSession.reveal and send for tabless Look around runs (#96700)', () => {
  it('previews a running tabless Look around on mobile without creating or persisting a desktop tab across completion and restart', async () => {
    const rig = await setupBotWithRunningLookAround()

    const reply = await dispatch(
      rig,
      'agentSession.reveal',
      { sessionId: LOOK, navigation: 'caller', backgroundPreview: true },
      MOBILE_CLIENT
    )
    expect(reply).toMatchObject({
      ok: true,
      result: {
        ok: true,
        sessionId: LOOK,
        workspaceId: rig.workspace,
        agent: 'claude',
        readable: true,
        tabless: true,
        title: 'Look around'
      }
    })

    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(false)
    expect(rig.host.tabs.getSessionTabId(LOOK)).toBeNull()
    expect(rig.store.getConversation(LOOK)?.reopenedAt).toBeUndefined()
    expect(savedIds(rig)).toEqual([HOME])
    expect(await desktopTabSessionIds(rig)).toEqual([HOME])

    // Finish the Look around run and physically restart the desktop runtime.
    rig.runtime.parts.bots.lookAround.update('bot-1', (state) => ({
      state: endRun(state, LOOK, 2_000),
      result: null
    }))
    const restarted = await physicalReload(rig)
    expect(restarted.host.tabs.isSessionTabVisible(LOOK)).toBe(false)
    expect(restarted.host.tabs.getSessionTabId(LOOK)).toBeNull()
    expect(savedIds(restarted)).toEqual([HOME])
    expect(await desktopTabSessionIds(restarted)).toEqual([HOME])
  })

  it('promotes a tabless Look around to a normal persisted desktop tab once the user sends a message', async () => {
    const rig = await setupBotWithRunningLookAround()
    // Focus Home chat on desktop first so we prove promoting Look around does not steal desktop focus.
    await dispatch(rig, 'agentSession.reveal', { sessionId: HOME }, DESKTOP_CLIENT)

    const reveal = await dispatch(
      rig,
      'agentSession.reveal',
      { sessionId: LOOK, navigation: 'caller', backgroundPreview: true },
      MOBILE_CLIENT
    )
    expect(reveal).toMatchObject({ ok: true, result: { ok: true, tabless: true } })
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(false)

    const sendSpy = vi.spyOn(rig.host, 'send')
    // A refused send must not create a desktop tab.
    sendSpy.mockResolvedValueOnce({
      ok: false,
      refusal: {
        code: 'agent_session_operation_invalid',
        message: 'rejected'
      }
    })
    const refused = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: '1800000000000-00000000000000000000000000000001',
          expectedRuntimeFence: 1,
          payloadFingerprint: 'a'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'nope' }] }
      },
      MOBILE_CLIENT
    )
    expect(refused).toMatchObject({ ok: true, result: { ok: false } })
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(false)
    expect(savedIds(rig)).toEqual([HOME])

    // An accepted user message promotes the Look around run into a normal desktop tab.
    sendSpy.mockResolvedValueOnce({
      ok: true,
      replayed: false,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 1 },
      value: {
        clientMessageId: '1800000000000-00000000000000000000000000000002',
        submission: {
          clientMessageId: '1800000000000-00000000000000000000000000000002',
          fence: 1,
          payloadFingerprint: 'b'.repeat(64),
          dispatchState: 'accepted',
          providerItemId: 'provider-1',
          reason: null,
          submittedAt: 1,
          resolvedAt: 2
        }
      }
    })
    const accepted = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: '1800000000000-00000000000000000000000000000002',
          expectedRuntimeFence: 1,
          payloadFingerprint: 'b'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Follow up' }] }
      },
      MOBILE_CLIENT
    )
    expect(accepted).toMatchObject({ ok: true, result: { ok: true } })
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    expect(await desktopTabSessionIds(rig)).toEqual([HOME, LOOK])

    // Desktop focus stays on Home chat while the calling phone selects the newly promoted tab.
    const desktopTabs = await rig.runtime.parts.tabs.listMobileSessionTabs(`id:${rig.workspace}`)
    expect(desktopTabs.tabs.find((t) => t.isActive)).toMatchObject({
      type: 'agent-session',
      sessionId: HOME
    })
    const phoneTabs = await rig.runtime.parts.tabs.listMobileSessionTabs(
      `id:${rig.workspace}`,
      MOBILE_DEVICE_ID
    )
    expect(phoneTabs.tabs.find((t) => t.isActive)).toMatchObject({
      type: 'agent-session',
      sessionId: LOOK
    })

    // Persists across desktop restart once the user engaged in it.
    const restarted = await physicalReload(rig)
    expect(restarted.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    expect(savedIds(restarted)).toEqual([HOME, LOOK])
    expect(await desktopTabSessionIds(restarted)).toEqual([HOME, LOOK])
  })

  it('still creates and focuses a normal desktop tab when desktop reveals a Look around run', async () => {
    const rig = await setupBotWithRunningLookAround()

    const reply = await dispatch(rig, 'agentSession.reveal', { sessionId: LOOK }, DESKTOP_CLIENT)
    expect(reply).toMatchObject({
      ok: true,
      result: { ok: true, sessionId: LOOK, workspaceId: rig.workspace, agent: 'claude' }
    })
    expect(hasTabless(reply)).toBe(false)
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    expect(await desktopTabSessionIds(rig)).toEqual([HOME, LOOK])
  })

  it('preserves an already-open desktop tab and still publishes normal closed chats when mobile reveals with backgroundPreview', async () => {
    const rig = await setupBotWithRunningLookAround()

    // Normal closed chat still opens as a desktop tab.
    const normal = await dispatch(
      rig,
      'agentSession.reveal',
      { sessionId: NORMAL_CLOSED, navigation: 'caller', backgroundPreview: true },
      MOBILE_CLIENT
    )
    expect(normal).toMatchObject({
      ok: true,
      result: { ok: true, sessionId: NORMAL_CLOSED, workspaceId: rig.workspace }
    })
    expect(hasTabless(normal)).toBe(false)
    expect(rig.host.tabs.isSessionTabVisible(NORMAL_CLOSED)).toBe(true)

    // A Look around that already has a desktop tab keeps it instead of switching to tabless preview.
    await dispatch(rig, 'agentSession.reveal', { sessionId: LOOK }, DESKTOP_CLIENT)
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    const alreadyOpen = await dispatch(
      rig,
      'agentSession.reveal',
      { sessionId: LOOK, navigation: 'caller', backgroundPreview: true },
      MOBILE_CLIENT
    )
    expect(alreadyOpen).toMatchObject({
      ok: true,
      result: { ok: true, sessionId: LOOK, workspaceId: rig.workspace }
    })
    expect(hasTabless(alreadyOpen)).toBe(false)
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
  })

  it('keeps older mobile clients working when backgroundPreview is omitted and rejects backgroundPreview without caller navigation', async () => {
    const rig = await setupBotWithRunningLookAround()

    const forbidden = await dispatch(
      rig,
      'agentSession.reveal',
      { sessionId: LOOK, backgroundPreview: true },
      DESKTOP_CLIENT
    )
    expect(forbidden).toMatchObject({ ok: false })

    // Older mobile sends navigation: 'caller' without backgroundPreview and expects a host tab.
    const legacy = await dispatch(
      rig,
      'agentSession.reveal',
      { sessionId: LOOK, navigation: 'caller' },
      MOBILE_CLIENT
    )
    expect(legacy).toMatchObject({
      ok: true,
      result: { ok: true, sessionId: LOOK, workspaceId: rig.workspace }
    })
    expect(hasTabless(legacy)).toBe(false)
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
  })
})
