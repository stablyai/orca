import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { agentSessionQuestionAttentionKey } from '../../../../shared/agent-session/view/agent-session-attention'
import { getDefaultNotificationSettings } from '../../../../shared/notifications/notification-settings-defaults'
import { KeyedJsonRowCache } from '../../../sqlite/row-cache/keyed-json-row-cache'
import { createStructuredAttentionMobileDelivery } from '../../agent-session/lifecycle/structured-agent-session-mobile-attention'
import { dismissalRows } from './mobile-notification-dismissal-entries'
import { MobileNotificationDismissalStore } from './mobile-notification-dismissal-store'
import { RuntimeMobileNotificationController } from './runtime-mobile-notification-controller'
import * as reconcileModule from './structured-attention-reconcile'

const dirs: string[] = []

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

// Guards #76146 (STA-32034): every chat's first status must not scan or copy the full phone notification history.
it('indexes persisted question deliveries instead of scanning notification history per chat', async () => {
  const now = 2_000_000
  vi.useFakeTimers({ toFake: ['Date'], now })
  const scope = {
    executionHostId: 'local',
    workspaceId: 'ws-1',
    workspaceKind: 'folder',
    wslDistro: null
  } as const
  const dir = mkdtempSync(join(tmpdir(), 'orca-qscan-perf-'))
  dirs.push(dir)

  const historySize = 1_000
  const seedEntries = Array.from({ length: historySize }, (_, i) => ({
    notificationId:
      i < 2
        ? agentSessionQuestionAttentionKey(scope, `chat-${i}`, `q-${i}`)
        : `agent-attention:local%00%00ws-1:turn-session-${i}:turn:t-${i}`,
    notificationEpoch: 'epoch-1',
    notificationSeq: i + 1,
    dismissedThrough: -1,
    expiresAt: now + 7 * 86400_000
  }))
  const cache = new KeyedJsonRowCache(join(dir, 'mobile-notification-dismissals.db'), {
    schemaVersion: 1,
    legacyPath: join(dir, 'mobile-notification-dismissals.json')
  })
  cache.write(dismissalRows(seedEntries))
  cache.close()

  const liveDeliveriesSpy = vi.spyOn(MobileNotificationDismissalStore.prototype, 'liveDeliveries')
  const questionSessionSpy = vi.spyOn(reconcileModule, 'questionDeliverySession')
  const reconcileSpy = vi.spyOn(reconcileModule, 'reconcileQuestion')

  const controller = new RuntimeMobileNotificationController()
  controller.configureDismissalStore(dir)
  const delivery = createStructuredAttentionMobileDelivery({
    readNotificationSettings: getDefaultNotificationSettings,
    now: () => now,
    readWorkspaceLabels: () => ({}),
    isMuted: () => false,
    readOrchestration: () => undefined,
    dispatch: controller.dispatch.bind(controller),
    reconcile: controller.reconcileStructuredPromptAttention.bind(controller),
    reconcileQuestion: controller.reconcileStructuredQuestionAttention
  })

  const observe = (index: number) => {
    const summary: AgentSessionStatusSummary = {
      sessionId: `chat-${index}`,
      workspaceId: 'ws-1',
      agent: index % 2 === 0 ? 'claude' : 'codex',
      status: 'idle',
      latestPrompt: '',
      updatedAt: now
    }
    delivery.observeStatus(summary, scope, { replay: true })
  }

  try {
    for (let i = 0; i < 200; i += 1) {
      observe(i)
    }

    const retired = controller
      .getMissedSince(0)
      .filter((event) => event.type === 'dismiss')
      .map((event) => event.notificationId)
    expect(retired).toEqual([
      'agent-attention:local%00%00ws-1:chat-0:question:q-0',
      'agent-attention:local%00%00ws-1:chat-1:question:q-1'
    ])
    // Zero full-history liveDeliveries copies; only the 2 matching chats run reconcileQuestion.
    expect(liveDeliveriesSpy).toHaveBeenCalledTimes(0)
    expect(reconcileSpy).toHaveBeenCalledTimes(2)
    // Index builds once on initial read (1000) and after each of the 2 retirements (999 + 998);
    // the remaining 197 chats perform 0 entry scans.
    expect(questionSessionSpy).toHaveBeenCalledTimes(2_997)

    // Observing 200 more chats with no pending questions performs 0 additional history scans.
    questionSessionSpy.mockClear()
    for (let i = 200; i < 400; i += 1) {
      observe(i)
    }
    expect(liveDeliveriesSpy).toHaveBeenCalledTimes(0)
    expect(reconcileSpy).toHaveBeenCalledTimes(2)
    expect(questionSessionSpy).toHaveBeenCalledTimes(0)
  } finally {
    await controller.closeDismissals()
  }
})
