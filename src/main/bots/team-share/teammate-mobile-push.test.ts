import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { sharedFolderWorkspaceId } from '../../../shared/workspace/identity/shared-folder-workspace-id'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { executionHostPushCoverage } from '../../notifications/execution-host-push-coverage'
import { createNotificationDeliveryService } from '../../notifications/notification-delivery-service'
import { createStructuredAttentionMobileDelivery } from '../../runtime/agent-session/lifecycle/structured-agent-session-mobile-attention'
import { RuntimeMobileNotificationController } from '../../runtime/push/notifications/runtime-mobile-notification-controller'
import { PushDispatcher } from '../../runtime/push/push-dispatcher'
import type { PushSendNotification } from '../../runtime/push/push-gateway-client'

const NOW = 1_760_000_000_000
const FUTURE_EXPIRY = 4_102_444_800_000
const BOT_FOLDER = 'folder-alpha'
const BOT_HOME = folderWorkspaceKey(BOT_FOLDER)
const SHARE_ID = 'share-alpha-a'
const EXECUTION_HOST = `runtime:shared-bot-${SHARE_ID}` as const
const SCOPED_HOME = folderWorkspaceKey(sharedFolderWorkspaceId(SHARE_ID, BOT_FOLDER))

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve()
  }
}

describe('teammate shared-agent mobile push forwarding and deduplication', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-teammate-mobile-push-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('forwards teammate shared-agent alerts under teammate settings, dedupes repeats, and retires on read or prompt settle', async () => {
    const banners: { title: string; body: string }[] = []
    const tray: boolean[] = []
    const sent: { registrationIds: string[]; notification: PushSendNotification }[] = []
    const promptSessionId = 'teammate-shared-chat-1'
    const promptPaneKey = chatPaneKey(promptSessionId)
    const promptScope: AgentSessionExecutionLocation = {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: null,
      workspaceId: SCOPED_HOME,
      workspaceKind: 'folder'
    }
    const promptOrigin = {
      scope: promptScope,
      sessionId: promptSessionId,
      cause: { kind: 'prompt' as const, promptId: 'prompt-teammate-1' },
      journalCursor: { epoch: 'epoch-shared-1', sequence: 4 }
    }
    const settings = {
      ...getDefaultSettings('/tmp/teammate').notifications,
      enabled: true,
      agentTaskComplete: false,
      agentNeedsInput: true
    }

    const controller = new RuntimeMobileNotificationController()
    controller.configureDismissalStore(dir)
    const phoneReg = {
      registrationId: 'reg-teammate-phone-1',
      tokenDigest: 'digest-teammate-phone-1',
      filter: { sound: true, onlyWhenDesktopAway: false, onlyWhenAgentNeedsInput: false },
      expiresAt: FUTURE_EXPIRY
    }
    const dispatcher = new PushDispatcher({
      client: {
        send: async (input) => {
          sent.push({
            registrationIds: [...input.registrationIds],
            notification: input.notification
          })
          return {
            ok: true,
            results: input.registrationIds.map((registrationId) => ({
              registrationId,
              status: 'queued' as const
            }))
          }
        }
      },
      registry: {
        listDevices: () => [{ deviceId: 'dev-teammate-phone-1', pushRegistration: phoneReg }],
        setPushRegistration: () => false
      },
      coverage: executionHostPushCoverage
    })
    dispatcher.start()
    const stopForwarding = controller.onDispatched((event) => dispatcher.enqueue(event))

    const service = createNotificationDeliveryService({
      readNotificationSettings: () => settings,
      findActiveWindow: () => null,
      isWindowVisible: () => false,
      setTrayAttention: (attention) => tray.push(attention),
      isNotificationSupported: () => true,
      dispatchMobileNotification: (payload) => controller.dispatch(payload),
      readAuthorizationStatus: async () => 'authorized',
      recordDeliveryOutcome: () => {},
      deliverNative: (_request, options) => {
        banners.push({ title: options.title, body: options.body })
        return { delivered: true }
      },
      platform: 'linux',
      now: () => NOW
    })

    // 1. Completion disabled by teammate's own settings -> neither banner nor phone push fires.
    expect(
      service.dispatch({
        source: 'agent-task-complete',
        surface: 'agent-session',
        notificationId: 'attn-done-1',
        attentionKey: 'attn-done-1',
        worktreeId: SCOPED_HOME,
        worktreeLabel: 'Alpha Helper',
        paneKey: promptPaneKey,
        executionHost: EXECUTION_HOST,
        agentState: 'done',
        agentTurnOutcome: 'success',
        agentBotSession: true
      })
    ).toEqual({ delivered: false, reason: 'source-disabled' })
    await flushMicrotasks()
    expect(tray).toEqual([true])
    expect(banners).toHaveLength(0)
    expect(sent).toHaveLength(0)

    // 2. Needs-input enabled by teammate's own settings -> banner + single phone push.
    expect(
      service.dispatch({
        source: 'agent-task-complete',
        surface: 'agent-session',
        notificationId: 'attn-prompt-1',
        attentionKey: 'attn-prompt-1',
        worktreeId: SCOPED_HOME,
        worktreeLabel: 'Alpha Helper',
        paneKey: promptPaneKey,
        executionHost: EXECUTION_HOST,
        structuredOrigin: promptOrigin,
        agentState: 'blocked',
        agentBotSession: true
      })
    ).toEqual({ delivered: true })
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(banners).toHaveLength(1)
    expect(sent[0].registrationIds).toEqual(['reg-teammate-phone-1'])
    expect(sent[0].notification).toMatchObject({
      source: 'agent-task-complete',
      agentState: 'needs-input',
      executionHost: EXECUTION_HOST,
      worktreeId: BOT_HOME,
      paneKey: promptPaneKey
    })

    // 3. Replaying the same attention key does not double-send to the phone.
    service.dispatch({
      source: 'agent-task-complete',
      surface: 'agent-session',
      notificationId: 'attn-prompt-1',
      attentionKey: 'attn-prompt-1',
      worktreeId: SCOPED_HOME,
      worktreeLabel: 'Alpha Helper',
      paneKey: promptPaneKey,
      executionHost: EXECUTION_HOST,
      structuredOrigin: promptOrigin,
      agentState: 'blocked',
      agentBotSession: true
    })
    await flushMicrotasks()
    expect(sent).toHaveLength(1)

    // 4. Settling the prompt (even with the renderer's scoped folder key) retires the mobile push.
    controller.reconcileStructuredPromptAttention({
      scope: promptScope,
      sessionId: promptSessionId,
      pendingPromptIds: [],
      journalCursor: { epoch: 'epoch-shared-1', sequence: 5 },
      executionHost: EXECUTION_HOST
    })
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1].notification).toMatchObject({
      kind: 'dismiss',
      notificationId: sent[0].notification.notificationId
    })

    // 5. Reading a completed shared-agent chat on the teammate desktop retires its mobile push.
    const completionSessionId = 'teammate-shared-chat-2'
    const completionPaneKey = chatPaneKey(completionSessionId)
    settings.agentTaskComplete = true
    expect(
      service.dispatch({
        source: 'agent-task-complete',
        surface: 'agent-session',
        notificationId: 'attn-done-2',
        attentionKey: 'attn-done-2',
        worktreeId: SCOPED_HOME,
        worktreeLabel: 'Alpha Helper',
        paneKey: completionPaneKey,
        executionHost: EXECUTION_HOST,
        structuredOrigin: {
          scope: promptScope,
          sessionId: completionSessionId,
          cause: { kind: 'completion', requestId: 'turn-teammate-2' },
          journalCursor: { epoch: 'epoch-shared-2', sequence: 2 }
        },
        agentState: 'done',
        agentTurnOutcome: 'success',
        agentBotSession: true
      })
    ).toEqual({ delivered: true })
    await vi.waitFor(() => expect(sent).toHaveLength(3))
    controller.acknowledgeAttention(
      {
        reads: [
          {
            paneKey: completionPaneKey,
            sessionId: completionSessionId,
            observedCursor: { epoch: 'epoch-shared-2', sequence: 2 }
          }
        ]
      },
      EXECUTION_HOST
    )
    await vi.waitFor(() => expect(sent).toHaveLength(4))
    expect(sent[3].notification).toMatchObject({
      kind: 'dismiss',
      notificationId: sent[2].notification.notificationId
    })

    stopForwarding()
    dispatcher.stop()
    await controller.closeDismissals()
  })

  it('keeps paired-server coverage dedupe active and keeps the owner’s phone silent for teammate work', async () => {
    const promptSessionId = 'teammate-shared-chat-1'
    const promptPaneKey = chatPaneKey(promptSessionId)
    const phoneReg = {
      registrationId: 'reg-teammate-phone-1',
      tokenDigest: 'digest-teammate-phone-1',
      filter: { sound: true, onlyWhenDesktopAway: false, onlyWhenAgentNeedsInput: false },
      expiresAt: FUTURE_EXPIRY
    }

    let coverageAsked = 0
    const coveredSent: string[][] = []
    const pairedDispatcher = new PushDispatcher({
      client: {
        send: async (input) => {
          coveredSent.push([...input.registrationIds])
          return {
            ok: true,
            results: input.registrationIds.map((registrationId) => ({
              registrationId,
              status: 'queued' as const
            }))
          }
        }
      },
      registry: {
        listDevices: () => [{ deviceId: 'dev-teammate-phone-1', pushRegistration: phoneReg }],
        setPushRegistration: () => false
      },
      coverage: {
        ask: async () => {
          coverageAsked += 1
          return new Set([phoneReg.tokenDigest])
        }
      }
    })
    pairedDispatcher.start()
    pairedDispatcher.enqueue({
      type: 'notification',
      emittedAt: NOW,
      source: 'agent-task-complete',
      title: 'Paired Server',
      body: 'Finished',
      worktreeId: BOT_HOME,
      paneKey: promptPaneKey,
      executionHost: 'runtime:paired-server-1',
      notificationId: 'paired-1',
      notificationSeq: 1,
      notificationEpoch: 'epoch-paired',
      agentState: 'blocked'
    })
    await vi.waitFor(() => expect(coverageAsked).toBe(1))
    await flushMicrotasks()
    expect(coveredSent).toEqual([])
    pairedDispatcher.stop()

    // Owner host mobile delivery never emits anything for teammate work (#73465).
    const ownerMobile: unknown[] = []
    const ownerDelivery = createStructuredAttentionMobileDelivery({
      readNotificationSettings: () => getDefaultSettings('/tmp/owner').notifications,
      readWorkspaceLabels: () => ({ worktreeLabel: 'Alpha Helper' }),
      isMuted: () => false,
      readOrchestration: () => undefined,
      isOwnerSession: (sessionId) => sessionId !== promptSessionId,
      dispatch: (event) => ownerMobile.push(event),
      reconcile: () => {}
    })
    ownerDelivery.deliver(
      {
        type: 'prompt',
        prompt: {
          sessionId: promptSessionId,
          scope: {
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            wslDistro: null,
            workspaceId: BOT_HOME,
            workspaceKind: 'folder'
          },
          promptId: 'prompt-teammate-1',
          raisedAt: NOW,
          journalCursor: { epoch: 'epoch-shared-1', sequence: 4 }
        }
      },
      undefined
    )
    expect(ownerMobile).toEqual([])
  })
})
