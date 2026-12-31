import { describe, expect, it, vi } from 'vitest'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { LOOK_AROUND_PROMPT_OPENING } from '../../../../../bots/look-around/bot-look-around-prompt'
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
import { chatTabCommandsSettled } from '../../../../terminal/layout/session-layout-apply.test-fixture'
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

  it('retries transient promotion failures and succeeds on the second attempt', async () => {
    const rig = await setupBotWithRunningLookAround()
    const sendSpy = vi.spyOn(rig.host, 'send')
    const transientOp = '1800000000000-00000000000000000000000000000010'
    sendSpy.mockResolvedValueOnce({
      ok: true,
      replayed: false,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 1 },
      value: {
        clientMessageId: transientOp,
        submission: {
          clientMessageId: transientOp,
          fence: 1,
          payloadFingerprint: 'c'.repeat(64),
          dispatchState: 'accepted',
          providerItemId: 'provider-1',
          reason: null,
          submittedAt: 1,
          resolvedAt: 2
        }
      }
    })

    const origPublish = rig.runtime.parts.chats.publishStructuredAgentSessionTab.bind(
      rig.runtime.parts.chats
    )
    const publishSpy = vi
      .spyOn(rig.runtime.parts.chats, 'publishStructuredAgentSessionTab')
      .mockRejectedValueOnce(new Error('transient layout write failure'))
      .mockImplementationOnce(origPublish)

    const transientReply = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: transientOp,
          expectedRuntimeFence: 1,
          payloadFingerprint: 'c'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'retry once' }] }
      },
      MOBILE_CLIENT
    )
    expect(transientReply).toMatchObject({ ok: true, result: { ok: true } })
    expect(publishSpy).toHaveBeenCalledTimes(2)
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    expect(await desktopTabSessionIds(rig)).toEqual([HOME, LOOK])
  })

  it('returns tabUnconfirmed on persistent promotion failure and repairs on replay once publication recovers', async () => {
    const rig = await setupBotWithRunningLookAround()
    const sendSpy = vi.spyOn(rig.host, 'send')
    const persistentOp = '1800000000000-00000000000000000000000000000011'
    sendSpy.mockResolvedValueOnce({
      ok: true,
      replayed: false,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 1 },
      value: {
        clientMessageId: persistentOp,
        submission: {
          clientMessageId: persistentOp,
          fence: 1,
          payloadFingerprint: 'd'.repeat(64),
          dispatchState: 'accepted',
          providerItemId: 'provider-2',
          reason: null,
          submittedAt: 1,
          resolvedAt: 2
        }
      }
    })
    const origPublish = rig.runtime.parts.chats.publishStructuredAgentSessionTab.bind(
      rig.runtime.parts.chats
    )
    const publishSpy = vi
      .spyOn(rig.runtime.parts.chats, 'publishStructuredAgentSessionTab')
      .mockRejectedValue(new Error('disk full'))

    const persistentReply = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: persistentOp,
          expectedRuntimeFence: 1,
          payloadFingerprint: 'd'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'still fails' }] }
      },
      MOBILE_CLIENT
    )
    expect(persistentReply).toMatchObject({
      ok: true,
      result: {
        ok: false,
        refusal: {
          code: 'agent_session_operation_unknown',
          details: { reason: 'tabUnconfirmed' }
        }
      }
    })
    expect(publishSpy).toHaveBeenCalledTimes(2)
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(false)

    // Replaying the same clientOperationId once publication recovers repairs the missing tab.
    publishSpy.mockImplementation(origPublish)
    sendSpy.mockResolvedValueOnce({
      ok: true,
      replayed: true,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 1 },
      value: {
        clientMessageId: persistentOp,
        submission: {
          clientMessageId: persistentOp,
          fence: 1,
          payloadFingerprint: 'd'.repeat(64),
          dispatchState: 'accepted',
          providerItemId: 'provider-2',
          reason: null,
          submittedAt: 1,
          resolvedAt: 2
        }
      }
    })
    const repairedReply = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: persistentOp,
          expectedRuntimeFence: 1,
          payloadFingerprint: 'd'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'still fails' }] }
      },
      MOBILE_CLIENT
    )
    expect(repairedReply).toMatchObject({ ok: true, result: { ok: true } })
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    expect(await desktopTabSessionIds(rig)).toEqual([HOME, LOOK])
  })

  it('still returns ok when only optional mobile focus selection fails after desktop tab creation', async () => {
    const rig = await setupBotWithRunningLookAround()
    vi.spyOn(rig.host, 'send').mockResolvedValueOnce({
      ok: true,
      replayed: false,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 1 },
      value: {
        clientMessageId: '1800000000000-00000000000000000000000000000012',
        submission: {
          clientMessageId: '1800000000000-00000000000000000000000000000012',
          fence: 1,
          payloadFingerprint: 'e'.repeat(64),
          dispatchState: 'accepted',
          providerItemId: 'provider-3',
          reason: null,
          submittedAt: 1,
          resolvedAt: 2
        }
      }
    })
    vi.spyOn(rig.runtime.parts.tabEdits.clientTabNavigation, 'selectCreated').mockRejectedValueOnce(
      new Error('phone focus hint failed')
    )
    const selectFailedReply = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: '1800000000000-00000000000000000000000000000012',
          expectedRuntimeFence: 1,
          payloadFingerprint: 'e'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'focus fails' }] }
      },
      MOBILE_CLIENT
    )
    expect(selectFailedReply).toMatchObject({ ok: true, result: { ok: true } })
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    expect(await desktopTabSessionIds(rig)).toEqual([HOME, LOOK])
  })

  it('does not reopen a promoted Look around tab on send replay after the user closes it on desktop', async () => {
    const rig = await setupBotWithRunningLookAround()
    const opId = '1800000000000-00000000000000000000000000000020'
    const sendSpy = vi.spyOn(rig.host, 'send')
    const makeAccepted = (replayed: boolean) => ({
      ok: true as const,
      replayed,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 1 },
      value: {
        clientMessageId: opId,
        submission: {
          clientMessageId: opId,
          fence: 1,
          payloadFingerprint: 'f'.repeat(64),
          dispatchState: 'accepted' as const,
          providerItemId: 'provider-replay',
          reason: null,
          submittedAt: 1,
          resolvedAt: 2
        }
      }
    })
    sendSpy.mockResolvedValueOnce(makeAccepted(false))

    const first = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: opId,
          expectedRuntimeFence: 1,
          payloadFingerprint: 'f'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'engage' }] }
      },
      MOBILE_CLIENT
    )
    expect(first).toMatchObject({ ok: true, result: { ok: true } })
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(true)

    // User explicitly closes the promoted tab on Desktop through the real tab-close path.
    const listedBeforeClose = await rig.runtime.parts.tabs.listMobileSessionTabs(
      `id:${rig.workspace}`
    )
    const promotedRow = listedBeforeClose.tabs.find(
      (tab) => tab.type === 'agent-session' && tab.sessionId === LOOK
    )
    expect(promotedRow).toBeDefined()
    const closed = await rig.runtime.parts.tabClose.closeMobileSessionTab(
      `id:${rig.workspace}`,
      promotedRow!.id,
      { person: 'owner', reason: 'user' }
    )
    expect(closed.refused).toBeFalsy()
    await chatTabCommandsSettled()
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(false)
    expect(await desktopTabSessionIds(rig)).toEqual([HOME])

    // Replaying the same clientOperationId must not reopen the tab the user closed.
    sendSpy.mockResolvedValueOnce(makeAccepted(true))
    const replayed = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: opId,
          expectedRuntimeFence: 1,
          payloadFingerprint: 'f'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'engage' }] }
      },
      MOBILE_CLIENT
    )
    expect(replayed).toMatchObject({ ok: true, result: { ok: true, replayed: true } })
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(false)
    expect(await desktopTabSessionIds(rig)).toEqual([HOME])

    // Even after a physical desktop restart, replaying the already-promoted op does not reopen it.
    const restarted = await physicalReload(rig)
    vi.spyOn(restarted.host, 'send').mockResolvedValueOnce(makeAccepted(true))
    const replayedAfterRestart = await dispatch(
      restarted,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: opId,
          expectedRuntimeFence: 1,
          payloadFingerprint: 'f'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'engage' }] }
      },
      MOBILE_CLIENT
    )
    expect(replayedAfterRestart).toMatchObject({ ok: true, result: { ok: true, replayed: true } })
    expect(restarted.host.tabs.isSessionTabVisible(LOOK)).toBe(false)
    expect(await desktopTabSessionIds(restarted)).toEqual([HOME])
  })

  it('promotes a legacy non-indexed Look around run after /clear clears its automatic conversationName', async () => {
    const profile = await authorityProfile([HOME], {
      visible: [HOME],
      records: [HOME, LOOK],
      recordFields: {
        [LOOK]: {
          conversationName: 'Look around',
          lastTurn: {
            state: 'settled',
            prompt: `${LOOK_AROUND_PROMPT_OPENING} check inbox`,
            at: 1_000
          }
        }
      }
    })
    const rig = await openAuthorityRuntime(profile)
    await rig.runtime.parts.chats.restoreStructuredAgentSessionTabs()
    await rig.host.tabs.setSessionTabVisibility(LOOK, false, undefined, { background: true })
    // Deliberately NOT registered in rig.runtime.parts.bots.lookAround (legacy classification).

    const cmdSpy = vi.spyOn(rig.host, 'conversationCommand')
    // Refused /clear does not create a desktop tab.
    cmdSpy.mockResolvedValueOnce({
      ok: false,
      refusal: { code: 'agent_session_operation_invalid', message: 'busy' }
    })
    const refused = await dispatch(
      rig,
      'agentSession.conversationCommand',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: '1800000000000-00000000000000000000000000000030',
          expectedRuntimeFence: 1,
          payloadFingerprint: '1'.repeat(64)
        },
        command: 'clear'
      },
      MOBILE_CLIENT
    )
    expect(refused).toMatchObject({ ok: true, result: { ok: false } })
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(false)

    // Accepted /clear clears the automatic conversationName before promotion runs.
    const clearOp = '1800000000000-00000000000000000000000000000031'
    cmdSpy.mockImplementationOnce(async () => {
      await rig.store.setConversationName(LOOK, null)
      return {
        ok: true,
        replayed: false,
        fence: 1,
        cursor: { epoch: 'epoch-1', sequence: 2 },
        value: { command: 'clear', state: 'completed' }
      }
    })
    // First simulate persistent promotion failure on /clear -> returns tabUnconfirmed.
    const origPublish = rig.runtime.parts.chats.publishStructuredAgentSessionTab.bind(
      rig.runtime.parts.chats
    )
    const publishSpy = vi
      .spyOn(rig.runtime.parts.chats, 'publishStructuredAgentSessionTab')
      .mockRejectedValue(new Error('disk full'))
    const failedClear = await dispatch(
      rig,
      'agentSession.conversationCommand',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: clearOp,
          expectedRuntimeFence: 1,
          payloadFingerprint: '2'.repeat(64)
        },
        command: 'clear'
      },
      MOBILE_CLIENT
    )
    expect(failedClear).toMatchObject({
      ok: true,
      result: {
        ok: false,
        refusal: {
          code: 'agent_session_operation_unknown',
          details: { reason: 'tabUnconfirmed' }
        }
      }
    })
    expect(publishSpy).toHaveBeenCalledTimes(2)
    expect(rig.store.getConversation(LOOK)?.conversationName).toBeUndefined()
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(false)

    // Replaying the same /clear op once publication recovers still promotes even after name was cleared.
    publishSpy.mockImplementation(origPublish)
    cmdSpy.mockResolvedValueOnce({
      ok: true,
      replayed: true,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 2 },
      value: { command: 'clear', state: 'completed' }
    })
    const accepted = await dispatch(
      rig,
      'agentSession.conversationCommand',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: clearOp,
          expectedRuntimeFence: 1,
          payloadFingerprint: '2'.repeat(64)
        },
        command: 'clear'
      },
      MOBILE_CLIENT
    )
    expect(accepted).toMatchObject({ ok: true, result: { ok: true } })
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    expect(await desktopTabSessionIds(rig)).toEqual([HOME, LOOK])

    const restarted = await physicalReload(rig)
    expect(restarted.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    expect(savedIds(restarted)).toEqual([HOME, LOOK])
  })

  it('retries when setSessionTabVisibility fails silently on attempt 1 and persists after restart', async () => {
    const rig = await setupBotWithRunningLookAround()
    const opId = '1800000000000-00000000000000000000000000000040'
    vi.spyOn(rig.host, 'send').mockResolvedValueOnce({
      ok: true,
      replayed: false,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 1 },
      value: {
        clientMessageId: opId,
        submission: {
          clientMessageId: opId,
          fence: 1,
          payloadFingerprint: '3'.repeat(64),
          dispatchState: 'accepted',
          providerItemId: 'provider-vis-retry',
          reason: null,
          submittedAt: 1,
          resolvedAt: 2
        }
      }
    })
    const origSetVis = rig.host.tabs.setSessionTabVisibility.bind(rig.host.tabs)
    const setVisSpy = vi
      .spyOn(rig.host.tabs, 'setSessionTabVisibility')
      .mockRejectedValueOnce(new Error('transient visibility db lock'))
      .mockImplementationOnce(origSetVis)

    const reply = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: opId,
          expectedRuntimeFence: 1,
          payloadFingerprint: '3'.repeat(64)
        },
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'visibility retry' }]
        }
      },
      MOBILE_CLIENT
    )
    expect(reply).toMatchObject({ ok: true, result: { ok: true } })
    expect(setVisSpy).toHaveBeenCalledTimes(2)
    expect(rig.host.tabs.getSessionTabId(LOOK)).not.toBeNull()
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(true)

    const restarted = await physicalReload(rig)
    expect(restarted.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    expect(savedIds(restarted)).toEqual([HOME, LOOK])
  })

  it('returns tabUnconfirmed when setSessionTabVisibility keeps failing silently and repairs on replay', async () => {
    const rig = await setupBotWithRunningLookAround()
    const opId = '1800000000000-00000000000000000000000000000041'
    const makeAccepted = (replayed: boolean): Awaited<ReturnType<typeof rig.host.send>> => ({
      ok: true,
      replayed,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 1 },
      value: {
        clientMessageId: opId,
        submission: {
          clientMessageId: opId,
          fence: 1,
          payloadFingerprint: '4'.repeat(64),
          dispatchState: 'accepted',
          providerItemId: 'provider-vis-fail',
          reason: null,
          submittedAt: 1,
          resolvedAt: 2
        }
      }
    })
    const sendSpy = vi.spyOn(rig.host, 'send').mockResolvedValueOnce(makeAccepted(false))
    const origSetVis = rig.host.tabs.setSessionTabVisibility.bind(rig.host.tabs)
    const setVisSpy = vi
      .spyOn(rig.host.tabs, 'setSessionTabVisibility')
      .mockRejectedValue(new Error('visibility write blocked'))

    const failed = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: opId,
          expectedRuntimeFence: 1,
          payloadFingerprint: '4'.repeat(64)
        },
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'visibility fails' }]
        }
      },
      MOBILE_CLIENT
    )
    expect(failed).toMatchObject({
      ok: true,
      result: {
        ok: false,
        refusal: {
          code: 'agent_session_operation_unknown',
          details: { reason: 'tabUnconfirmed' }
        }
      }
    })
    expect(setVisSpy).toHaveBeenCalledTimes(2)
    expect(rig.host.tabs.getSessionTabId(LOOK)).toBeNull()
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(false)

    // Even though the failed publish projected a transient live row, replaying repairs durable visibility.
    setVisSpy.mockImplementation(origSetVis)
    sendSpy.mockResolvedValueOnce(makeAccepted(true))
    const repaired = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: opId,
          expectedRuntimeFence: 1,
          payloadFingerprint: '4'.repeat(64)
        },
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'visibility fails' }]
        }
      },
      MOBILE_CLIENT
    )
    expect(repaired).toMatchObject({ ok: true, result: { ok: true } })
    expect(rig.host.tabs.getSessionTabId(LOOK)).not.toBeNull()
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(true)

    const restarted = await physicalReload(rig)
    expect(restarted.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    expect(savedIds(restarted)).toEqual([HOME, LOOK])
  })

  it('preserves teammate-list promotion without requiring owner host tab visibility', async () => {
    const rig = await setupBotWithRunningLookAround()
    const opId = '1800000000000-00000000000000000000000000000042'
    vi.spyOn(rig.host, 'send').mockResolvedValueOnce({
      ok: true,
      replayed: false,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 1 },
      value: {
        clientMessageId: opId,
        submission: {
          clientMessageId: opId,
          fence: 1,
          payloadFingerprint: '5'.repeat(64),
          dispatchState: 'accepted',
          providerItemId: 'provider-teammate',
          reason: null,
          submittedAt: 1,
          resolvedAt: 2
        }
      }
    })
    const publishSpy = vi
      .spyOn(rig.runtime.parts.chats, 'publishStructuredAgentSessionTab')
      .mockImplementationOnce(async (input) => {
        input.capture?.({
          tableId: null,
          personList: `person:teammate-1:${rig.workspace}`,
          presentation: { raw: null, saved: [] }
        })
      })
    const selectSpy = vi
      .spyOn(rig.runtime.parts.tabEdits.clientTabNavigation, 'selectCreated')
      .mockResolvedValue(true)

    const reply = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: opId,
          expectedRuntimeFence: 1,
          payloadFingerprint: '5'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'teammate send' }] }
      },
      MOBILE_CLIENT
    )
    expect(reply).toMatchObject({ ok: true, result: { ok: true } })
    expect(publishSpy).toHaveBeenCalledTimes(1)
    expect(selectSpy).toHaveBeenCalledWith(
      `person:teammate-1:${rig.workspace}`,
      { sessionId: LOOK },
      MOBILE_DEVICE_ID
    )
    expect(rig.host.tabs.getSessionTabId(LOOK)).toBeNull()
  })

  it('does not reopen a closed tab when an earlier pending op is replayed after a later op promoted it', async () => {
    const rig = await setupBotWithRunningLookAround()
    const opA = '1800000000000-00000000000000000000000000000050'
    const opB = '1800000000000-00000000000000000000000000000051'
    const makeAccepted = (
      opId: string,
      fp: string,
      replayed: boolean
    ): Awaited<ReturnType<typeof rig.host.send>> => ({
      ok: true,
      replayed,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 1 },
      value: {
        clientMessageId: opId,
        submission: {
          clientMessageId: opId,
          fence: 1,
          payloadFingerprint: fp.repeat(64),
          dispatchState: 'accepted',
          providerItemId: `provider-${opId}`,
          reason: null,
          submittedAt: 1,
          resolvedAt: 2
        }
      }
    })
    const sendSpy = vi.spyOn(rig.host, 'send')
    const origPublish = rig.runtime.parts.chats.publishStructuredAgentSessionTab.bind(
      rig.runtime.parts.chats
    )
    const publishSpy = vi
      .spyOn(rig.runtime.parts.chats, 'publishStructuredAgentSessionTab')
      .mockRejectedValue(new Error('transient disk error'))

    // 1. Op A is accepted, both promotion attempts fail -> op A is pending.
    sendSpy.mockResolvedValueOnce(makeAccepted(opA, '6', false))
    const failedA = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: opA,
          expectedRuntimeFence: 1,
          payloadFingerprint: '6'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'first' }] }
      },
      MOBILE_CLIENT
    )
    expect(failedA).toMatchObject({
      ok: true,
      result: { ok: false, refusal: { code: 'agent_session_operation_unknown' } }
    })

    // 2. Op B is accepted and successfully promotes the tab.
    publishSpy.mockImplementation(origPublish)
    sendSpy.mockResolvedValueOnce(makeAccepted(opB, '7', false))
    const okB = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: opB,
          expectedRuntimeFence: 1,
          payloadFingerprint: '7'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'second' }] }
      },
      MOBILE_CLIENT
    )
    expect(okB).toMatchObject({ ok: true, result: { ok: true } })
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(true)

    // 3. User explicitly closes the promoted tab on Desktop.
    const listedBeforeClose = await rig.runtime.parts.tabs.listMobileSessionTabs(
      `id:${rig.workspace}`
    )
    const promotedRow = listedBeforeClose.tabs.find(
      (tab) => tab.type === 'agent-session' && tab.sessionId === LOOK
    )
    expect(promotedRow).toBeDefined()
    const closed = await rig.runtime.parts.tabClose.closeMobileSessionTab(
      `id:${rig.workspace}`,
      promotedRow!.id,
      { person: 'owner', reason: 'user' }
    )
    expect(closed.refused).toBeFalsy()
    await chatTabCommandsSettled()
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(false)

    // 4. Replaying op A must NOT reopen the closed tab.
    publishSpy.mockClear()
    sendSpy.mockResolvedValueOnce(makeAccepted(opA, '6', true))
    const replayedA = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: opA,
          expectedRuntimeFence: 1,
          payloadFingerprint: '6'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'first' }] }
      },
      MOBILE_CLIENT
    )
    expect(replayedA).toMatchObject({ ok: true, result: { ok: true, replayed: true } })
    expect(publishSpy).not.toHaveBeenCalled()
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(false)
    expect(await desktopTabSessionIds(rig)).toEqual([HOME])
  })

  it('does not reopen a closed tab when an earlier pending op is replayed after desktop revealed and closed it', async () => {
    const rig = await setupBotWithRunningLookAround()
    const opA = '1800000000000-00000000000000000000000000000052'
    const makeAccepted = (replayed: boolean): Awaited<ReturnType<typeof rig.host.send>> => ({
      ok: true,
      replayed,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 1 },
      value: {
        clientMessageId: opA,
        submission: {
          clientMessageId: opA,
          fence: 1,
          payloadFingerprint: '8'.repeat(64),
          dispatchState: 'accepted',
          providerItemId: 'provider-opA-desktop-close',
          reason: null,
          submittedAt: 1,
          resolvedAt: 2
        }
      }
    })
    const sendSpy = vi.spyOn(rig.host, 'send').mockResolvedValueOnce(makeAccepted(false))
    const origPublish = rig.runtime.parts.chats.publishStructuredAgentSessionTab.bind(
      rig.runtime.parts.chats
    )
    const publishSpy = vi
      .spyOn(rig.runtime.parts.chats, 'publishStructuredAgentSessionTab')
      .mockRejectedValue(new Error('transient disk error'))

    const failedA = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: opA,
          expectedRuntimeFence: 1,
          payloadFingerprint: '8'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'first' }] }
      },
      MOBILE_CLIENT
    )
    expect(failedA).toMatchObject({
      ok: true,
      result: { ok: false, refusal: { code: 'agent_session_operation_unknown' } }
    })

    // Desktop reveals the run directly and then closes the tab (op A stays pending in memory).
    publishSpy.mockImplementation(origPublish)
    await dispatch(rig, 'agentSession.reveal', { sessionId: LOOK }, DESKTOP_CLIENT)
    const listedBeforeClose = await rig.runtime.parts.tabs.listMobileSessionTabs(
      `id:${rig.workspace}`
    )
    const promotedRow = listedBeforeClose.tabs.find(
      (tab) => tab.type === 'agent-session' && tab.sessionId === LOOK
    )
    await rig.runtime.parts.tabClose.closeMobileSessionTab(`id:${rig.workspace}`, promotedRow!.id, {
      person: 'owner',
      reason: 'user'
    })
    await chatTabCommandsSettled()

    // Replaying op A must honor the explicit close even though op A was still pending in memory.
    publishSpy.mockClear()
    sendSpy.mockResolvedValueOnce(makeAccepted(true))
    const replayedA = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: opA,
          expectedRuntimeFence: 1,
          payloadFingerprint: '8'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'first' }] }
      },
      MOBILE_CLIENT
    )
    expect(replayedA).toMatchObject({ ok: true, result: { ok: true, replayed: true } })
    expect(publishSpy).not.toHaveBeenCalled()
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(false)
    expect(await desktopTabSessionIds(rig)).toEqual([HOME])
  })

  it('preserves failed legacy /clear promotion eligibility across host restart for replay and new sends, while still respecting later close', async () => {
    const profile = await authorityProfile([HOME], {
      visible: [HOME],
      records: [HOME, LOOK],
      recordFields: {
        [LOOK]: {
          conversationName: 'Look around',
          lastTurn: {
            state: 'settled',
            prompt: `${LOOK_AROUND_PROMPT_OPENING} check inbox`,
            at: 1_000
          }
        }
      }
    })
    const rig = await openAuthorityRuntime(profile)
    await rig.runtime.parts.chats.restoreStructuredAgentSessionTabs()
    await rig.host.tabs.setSessionTabVisibility(LOOK, false, undefined, { background: true })

    const clearOp = '1800000000000-00000000000000000000000000000060'
    vi.spyOn(rig.host, 'conversationCommand').mockImplementationOnce(async () => {
      await rig.store.setConversationName(LOOK, null)
      return {
        ok: true,
        replayed: false,
        fence: 1,
        cursor: { epoch: 'epoch-1', sequence: 2 },
        value: { command: 'clear', state: 'completed' }
      }
    })
    vi.spyOn(rig.runtime.parts.chats, 'publishStructuredAgentSessionTab').mockRejectedValue(
      new Error('disk full')
    )

    const failedClear = await dispatch(
      rig,
      'agentSession.conversationCommand',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: clearOp,
          expectedRuntimeFence: 1,
          payloadFingerprint: '9'.repeat(64)
        },
        command: 'clear'
      },
      MOBILE_CLIENT
    )
    expect(failedClear).toMatchObject({
      ok: true,
      result: {
        ok: false,
        refusal: {
          code: 'agent_session_operation_unknown',
          details: { reason: 'tabUnconfirmed' }
        }
      }
    })
    expect(rig.store.getConversation(LOOK)?.conversationName).toBeUndefined()
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(false)

    // Physical host restart clears all in-memory promotion state.
    const restarted = await physicalReload(rig)
    expect(restarted.store.getConversation(LOOK)?.conversationName).toBeUndefined()
    expect(restarted.host.tabs.isSessionTabVisible(LOOK)).toBe(false)

    // (a) Replaying /clear after restart recovers durable eligibility and publishes the tab.
    vi.spyOn(restarted.host, 'conversationCommand').mockResolvedValueOnce({
      ok: true,
      replayed: true,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 2 },
      value: { command: 'clear', state: 'completed' }
    })
    const replayedClear = await dispatch(
      restarted,
      'agentSession.conversationCommand',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: clearOp,
          expectedRuntimeFence: 1,
          payloadFingerprint: '9'.repeat(64)
        },
        command: 'clear'
      },
      MOBILE_CLIENT
    )
    expect(replayedClear).toMatchObject({ ok: true, result: { ok: true } })
    expect(restarted.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    expect(await desktopTabSessionIds(restarted)).toEqual([HOME, LOOK])

    // (c) Once promoted and explicitly closed, post-restart replay does NOT reopen the closed tab.
    const listedBeforeClose = await restarted.runtime.parts.tabs.listMobileSessionTabs(
      `id:${restarted.workspace}`
    )
    const promotedRow = listedBeforeClose.tabs.find(
      (tab) => tab.type === 'agent-session' && tab.sessionId === LOOK
    )
    await restarted.runtime.parts.tabClose.closeMobileSessionTab(
      `id:${restarted.workspace}`,
      promotedRow!.id,
      { person: 'owner', reason: 'user' }
    )
    await chatTabCommandsSettled()
    const restartedAfterClose = await physicalReload(restarted)
    vi.spyOn(restartedAfterClose.host, 'conversationCommand').mockResolvedValueOnce({
      ok: true,
      replayed: true,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 2 },
      value: { command: 'clear', state: 'completed' }
    })
    const replayAfterClose = await dispatch(
      restartedAfterClose,
      'agentSession.conversationCommand',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: clearOp,
          expectedRuntimeFence: 1,
          payloadFingerprint: '9'.repeat(64)
        },
        command: 'clear'
      },
      MOBILE_CLIENT
    )
    expect(replayAfterClose).toMatchObject({ ok: true, result: { ok: true, replayed: true } })
    expect(restartedAfterClose.host.tabs.isSessionTabVisible(LOOK)).toBe(false)
    expect(await desktopTabSessionIds(restartedAfterClose)).toEqual([HOME])
  })

  it('recovers failed legacy /clear promotion eligibility across host restart on a subsequent new send', async () => {
    const profile = await authorityProfile([HOME], {
      visible: [HOME],
      records: [HOME, LOOK],
      recordFields: {
        [LOOK]: {
          conversationName: 'Look around',
          lastTurn: {
            state: 'settled',
            prompt: `${LOOK_AROUND_PROMPT_OPENING} check inbox`,
            at: 1_000
          }
        }
      }
    })
    const rig = await openAuthorityRuntime(profile)
    await rig.runtime.parts.chats.restoreStructuredAgentSessionTabs()
    await rig.host.tabs.setSessionTabVisibility(LOOK, false, undefined, { background: true })

    vi.spyOn(rig.host, 'conversationCommand').mockImplementationOnce(async () => {
      await rig.store.setConversationName(LOOK, null)
      return {
        ok: true,
        replayed: false,
        fence: 1,
        cursor: { epoch: 'epoch-1', sequence: 2 },
        value: { command: 'clear', state: 'completed' }
      }
    })
    vi.spyOn(rig.runtime.parts.chats, 'publishStructuredAgentSessionTab').mockRejectedValue(
      new Error('disk full')
    )

    const failedClear = await dispatch(
      rig,
      'agentSession.conversationCommand',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: '1800000000000-00000000000000000000000000000061',
          expectedRuntimeFence: 1,
          payloadFingerprint: 'a'.repeat(64)
        },
        command: 'clear'
      },
      MOBILE_CLIENT
    )
    expect(failedClear).toMatchObject({
      ok: true,
      result: { ok: false, refusal: { details: { reason: 'tabUnconfirmed' } } }
    })

    // Physical host restart -> user sends a brand-new follow-up message.
    const restarted = await physicalReload(rig)
    const followUpOp = '1800000000000-00000000000000000000000000000062'
    vi.spyOn(restarted.host, 'send').mockResolvedValueOnce({
      ok: true,
      replayed: false,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 3 },
      value: {
        clientMessageId: followUpOp,
        submission: {
          clientMessageId: followUpOp,
          fence: 1,
          payloadFingerprint: 'b'.repeat(64),
          dispatchState: 'accepted',
          providerItemId: 'provider-followup',
          reason: null,
          submittedAt: 2,
          resolvedAt: 3
        }
      }
    })
    const followUp = await dispatch(
      restarted,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: followUpOp,
          expectedRuntimeFence: 1,
          payloadFingerprint: 'b'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'follow up' }] }
      },
      MOBILE_CLIENT
    )
    expect(followUp).toMatchObject({ ok: true, result: { ok: true } })
    expect(restarted.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    expect(await desktopTabSessionIds(restarted)).toEqual([HOME, LOOK])

    const persisted = await physicalReload(restarted)
    expect(persisted.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    expect(savedIds(persisted)).toEqual([HOME, LOOK])
  })

  it('records pending promotion state and recovers across restart when startup restoration rejects after legacy /clear', async () => {
    const profile = await authorityProfile([HOME], {
      visible: [HOME],
      records: [HOME, LOOK],
      recordFields: {
        [LOOK]: {
          conversationName: 'Look around',
          lastTurn: {
            state: 'settled',
            prompt: `${LOOK_AROUND_PROMPT_OPENING} check inbox`,
            at: 1_000
          }
        }
      }
    })
    const rig = await openAuthorityRuntime(profile)
    await rig.runtime.parts.chats.restoreStructuredAgentSessionTabs()
    await rig.host.tabs.setSessionTabVisibility(LOOK, false, undefined, { background: true })

    const clearOp = '1800000000000-00000000000000000000000000000070'
    vi.spyOn(rig.host, 'conversationCommand').mockImplementationOnce(async () => {
      await rig.store.setConversationName(LOOK, null)
      return {
        ok: true,
        replayed: false,
        fence: 1,
        cursor: { epoch: 'epoch-1', sequence: 2 },
        value: { command: 'clear', state: 'completed' }
      }
    })
    vi.spyOn(
      rig.runtime.parts.chats,
      'prepareStructuredAgentSessionStartupRestoration'
    ).mockRejectedValueOnce(new Error('startup restoration failed'))

    const failedClear = await dispatch(
      rig,
      'agentSession.conversationCommand',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: clearOp,
          expectedRuntimeFence: 1,
          payloadFingerprint: 'c'.repeat(64)
        },
        command: 'clear'
      },
      MOBILE_CLIENT
    )
    expect(failedClear).toMatchObject({
      ok: true,
      result: {
        ok: false,
        refusal: {
          code: 'agent_session_operation_unknown',
          details: { reason: 'tabUnconfirmed' }
        }
      }
    })
    expect(rig.store.getConversation(LOOK)?.tabPromotionPending).toBe(true)
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(false)

    // Physical host restart -> replaying /clear recovers eligibility and publishes the desktop tab.
    const restarted = await physicalReload(rig)
    expect(restarted.store.getConversation(LOOK)?.tabPromotionPending).toBe(true)
    vi.spyOn(restarted.host, 'conversationCommand').mockResolvedValueOnce({
      ok: true,
      replayed: true,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 2 },
      value: { command: 'clear', state: 'completed' }
    })

    const replayedClear = await dispatch(
      restarted,
      'agentSession.conversationCommand',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: clearOp,
          expectedRuntimeFence: 1,
          payloadFingerprint: 'c'.repeat(64)
        },
        command: 'clear'
      },
      MOBILE_CLIENT
    )
    expect(replayedClear).toMatchObject({ ok: true, result: { ok: true, replayed: true } })
    expect(restarted.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    expect(restarted.store.getConversation(LOOK)?.tabPromotionPending).toBeUndefined()
    expect(await desktopTabSessionIds(restarted)).toEqual([HOME, LOOK])

    const persisted = await physicalReload(restarted)
    expect(persisted.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    expect(savedIds(persisted)).toEqual([HOME, LOOK])
  })

  it('returns ok without writing pending state when startup restoration rejects after the tab is already present', async () => {
    const rig = await setupBotWithRunningLookAround()
    const opId = '1800000000000-00000000000000000000000000000071'
    const makeAccepted = (replayed: boolean): Awaited<ReturnType<typeof rig.host.send>> => ({
      ok: true,
      replayed,
      fence: 1,
      cursor: { epoch: 'epoch-1', sequence: 1 },
      value: {
        clientMessageId: opId,
        submission: {
          clientMessageId: opId,
          fence: 1,
          payloadFingerprint: 'd'.repeat(64),
          dispatchState: 'accepted',
          providerItemId: 'provider-restoration-already-open',
          reason: null,
          submittedAt: 1,
          resolvedAt: 2
        }
      }
    })
    const sendSpy = vi.spyOn(rig.host, 'send').mockResolvedValueOnce(makeAccepted(false))
    vi.spyOn(
      rig.runtime.parts.chats,
      'prepareStructuredAgentSessionStartupRestoration'
    ).mockImplementationOnce(async () => {
      // Desktop already materialized the tab before startup restoration rejected.
      await rig.runtime.parts.chats.publishStructuredAgentSessionTab({
        person: 'owner',
        workspaceId: rig.workspace,
        sessionId: LOOK,
        agent: 'claude',
        activate: false
      })
      throw new Error('late startup restoration error')
    })

    const reply = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: opId,
          expectedRuntimeFence: 1,
          payloadFingerprint: 'd'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'continue' }] }
      },
      MOBILE_CLIENT
    )
    expect(reply).toMatchObject({ ok: true, result: { ok: true } })
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(true)
    expect(rig.store.getConversation(LOOK)?.tabPromotionPending).toBeUndefined()

    // Explicit close followed by replay must not reopen the tab because no pending state was stored.
    const listedBeforeClose = await rig.runtime.parts.tabs.listMobileSessionTabs(
      `id:${rig.workspace}`
    )
    const promotedRow = listedBeforeClose.tabs.find(
      (tab) => tab.type === 'agent-session' && tab.sessionId === LOOK
    )
    await rig.runtime.parts.tabClose.closeMobileSessionTab(`id:${rig.workspace}`, promotedRow!.id, {
      person: 'owner',
      reason: 'user'
    })
    await chatTabCommandsSettled()

    const publishSpy = vi.spyOn(rig.runtime.parts.chats, 'publishStructuredAgentSessionTab')
    sendSpy.mockResolvedValueOnce(makeAccepted(true))
    const replayed = await dispatch(
      rig,
      'agentSession.send',
      {
        envelope: {
          sessionId: LOOK,
          clientOperationId: opId,
          expectedRuntimeFence: 1,
          payloadFingerprint: 'd'.repeat(64)
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'continue' }] }
      },
      MOBILE_CLIENT
    )
    expect(replayed).toMatchObject({ ok: true, result: { ok: true, replayed: true } })
    expect(publishSpy).not.toHaveBeenCalled()
    expect(rig.host.tabs.isSessionTabVisible(LOOK)).toBe(false)
    expect(await desktopTabSessionIds(rig)).toEqual([HOME])
  })
})
