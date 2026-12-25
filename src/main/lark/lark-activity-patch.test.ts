import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectorTurnActivityStep } from '../../shared/connectors/connector-turn-activity-contract'
import { dispatchLarkActivityPatch, INITIAL_STATUS_KEY } from './lark-activity-patch'
import type { LarkCard2 } from './lark-progress-cards'
import type { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'
import {
  acquireStatusCardUpdate,
  patchLiveStatusCard,
  type LarkLivePatchOutcome
} from './lark-status-card-patch'
import { createLarkTurnUi } from './lark-status-cards'

const TEST_APP_ID = 'cli_test_app_0001'
const TEST_EXTERNAL_ID = `${TEST_APP_ID}:oc_chat_alpha`
const TEST_CARD_ID = 'om_card_0001'
const THROTTLE_MS = 3_000

async function createTestHarness(patchCard: (card: LarkCard2) => Promise<LarkLivePatchOutcome>) {
  let nowMs = 1_700_000_000_000
  const store = new LarkStateStore(':memory:')
  const raw = {
    sendMessage: vi.fn(async () => ({ messageId: TEST_CARD_ID })),
    deleteMessage: vi.fn(async () => {}),
    patchCardMessage: vi.fn(async (_messageId: string, _card: unknown) => {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the LarkRestClient methods used by createLarkTurnUi
  const client = raw as unknown as LarkRestClient
  const turnUi = createLarkTurnUi({
    stateStore: store,
    getClient: () => client,
    replyInThreadDisabled: new Set(),
    now: () => nowMs,
    patchThrottleMs: THROTTLE_MS
  })
  const slot = await turnUi.open({
    accountId: TEST_APP_ID,
    externalId: TEST_EXTERNAL_ID,
    deliveryId: 'om_msg_0001',
    meta: {
      appId: TEST_APP_ID,
      botName: 'Kestrel',
      chatId: 'oc_chat_alpha',
      isGroup: false,
      inboundMessageId: 'om_msg_0001'
    }
  })
  const patchSpy = vi.fn(
    (_client: LarkRestClient, _appId: string, _messageId: string, card: LarkCard2) =>
      patchCard(card)
  )

  return {
    slot,
    store,
    client,
    raw,
    turnUi,
    patchSpy,
    advanceNow: (ms: number) => {
      nowMs += ms
    },
    dispatch: (event: Parameters<typeof dispatchLarkActivityPatch>[0]['event']) =>
      dispatchLarkActivityPatch({
        turns: turnUi.turns,
        externalId: TEST_EXTERNAL_ID,
        event,
        now: () => nowMs,
        patchThrottleMs: THROTTLE_MS,
        getClient: () => client,
        isWatching: () => true,
        patchCard: patchSpy
      }),
    close: () => {
      turnUi.clearAccount()
      store.close()
    }
  }
}

describe('dispatchLarkActivityPatch failed patch retry', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('retries a rejected patch (including coalesced same-window activity) until accepted and resets count on success', async () => {
    vi.useFakeTimers()
    const firstPatchGate = Promise.withResolvers<LarkLivePatchOutcome>()
    const results: LarkLivePatchOutcome[] = ['sent', 'rejected', 'rejected', 'sent']
    let callIndex = 0
    const h = await createTestHarness(() => {
      callIndex += 1
      return callIndex === 1 ? firstPatchGate.promise : Promise.resolve(results.shift() ?? 'sent')
    })
    try {
      const nineSteps: ConnectorTurnActivityStep[] = Array.from({ length: 9 }, (_, i) => ({
        title: `Step ${i + 1}`,
        status: i === 0 ? 'in_progress' : 'pending'
      }))

      h.advanceNow(3_500)
      const firstDispatch = h.dispatch({ text: 'Checking config', steps: nineSteps })
      expect(h.patchSpy).toHaveBeenCalledTimes(1)

      // Coalesced activity changes only step 9 (outside the 8-step rendered window) while PATCH 1 is in flight.
      const updatedNineSteps = nineSteps.map((step, i) =>
        i === 8 ? { ...step, title: 'Step 9 revised' } : step
      )
      await h.dispatch({ text: 'Checking config', steps: updatedNineSteps })
      expect(h.patchSpy).toHaveBeenCalledTimes(1)

      // PATCH 1 is rejected; a retry must be queued on the throttle timer despite equal rendered key.
      firstPatchGate.resolve('rejected')
      await firstDispatch
      expect(h.slot.meta.lastPatchedKey).toBe(INITIAL_STATUS_KEY)
      expect(h.slot.meta.trailingPatchTimer).toBeDefined()

      h.advanceNow(THROTTLE_MS)
      await vi.advanceTimersByTimeAsync(THROTTLE_MS)
      expect(h.patchSpy).toHaveBeenCalledTimes(2)
      expect(h.slot.meta.lastPatchedKey).toContain('Checking config\0')
      expect(h.slot.meta.failedPatchRetries).toBe(0)
      expect(h.slot.meta.trailingPatchTimer).toBeUndefined()

      // Retry count was reset on success, so a later failure still gets both retries before succeeding.
      h.advanceNow(3_500)
      await h.dispatch({ text: 'Building bundle' })
      expect(h.patchSpy).toHaveBeenCalledTimes(3)

      h.advanceNow(THROTTLE_MS)
      await vi.advanceTimersByTimeAsync(THROTTLE_MS)
      expect(h.patchSpy).toHaveBeenCalledTimes(4)

      h.advanceNow(THROTTLE_MS)
      await vi.advanceTimersByTimeAsync(THROTTLE_MS)
      expect(h.patchSpy).toHaveBeenCalledTimes(5)
      expect(h.slot.meta.lastPatchedKey).toBe('Building bundle\0')
      expect(h.slot.meta.failedPatchRetries).toBe(0)
    } finally {
      h.close()
    }
  })

  it('gives a command the same icon with and without a description', async () => {
    const h = await createTestHarness(async () => 'sent')
    try {
      const icons: unknown[] = []
      for (const event of [
        { text: 'Running a command', command: true as const },
        { text: 'Checking the open reports', command: true as const },
        { text: 'Reading notes.md' }
      ]) {
        h.advanceNow(3_500)
        await h.dispatch(event)
        icons.push(/"token":"(\w+)"/.exec(JSON.stringify(h.patchSpy.mock.lastCall))?.[1])
      }
      expect(icons).toEqual(['code_outlined', 'code_outlined', 'time_outlined'])
    } finally {
      h.close()
    }
  })

  it('stops retrying persistent failures after the bounded retry limit', async () => {
    vi.useFakeTimers()
    const h = await createTestHarness(async () => 'rejected')
    try {
      h.advanceNow(3_500)
      await h.dispatch({ text: 'Running lint' })
      expect(h.patchSpy).toHaveBeenCalledTimes(1)

      h.advanceNow(THROTTLE_MS)
      await vi.advanceTimersByTimeAsync(THROTTLE_MS)
      expect(h.patchSpy).toHaveBeenCalledTimes(2)

      h.advanceNow(THROTTLE_MS)
      await vi.advanceTimersByTimeAsync(THROTTLE_MS)
      expect(h.patchSpy).toHaveBeenCalledTimes(3)
      expect(h.slot.meta.trailingPatchTimer).toBeUndefined()

      h.advanceNow(THROTTLE_MS * 5)
      await vi.advanceTimersByTimeAsync(THROTTLE_MS * 5)
      expect(h.patchSpy).toHaveBeenCalledTimes(3)
    } finally {
      h.close()
    }
  })

  it('cancels a queued retry when settlement shifts the turn before the throttle timer fires', async () => {
    vi.useFakeTimers()
    const h = await createTestHarness(async () => 'rejected')
    try {
      h.advanceNow(3_500)
      await h.dispatch({ text: 'Verifying output' })
      expect(h.patchSpy).toHaveBeenCalledTimes(1)
      expect(h.slot.meta.trailingPatchTimer).toBeDefined()

      h.turnUi.shiftTurn(TEST_EXTERNAL_ID)
      expect(h.slot.meta.trailingPatchTimer).toBeUndefined()

      h.advanceNow(THROTTLE_MS * 3)
      await vi.advanceTimersByTimeAsync(THROTTLE_MS * 3)
      expect(h.patchSpy).toHaveBeenCalledTimes(1)
    } finally {
      h.close()
    }
  })

  it('skips an equal render after a retried patch succeeds', async () => {
    vi.useFakeTimers()
    const results: LarkLivePatchOutcome[] = ['rejected', 'sent']
    const h = await createTestHarness(async () => results.shift() ?? 'sent')
    try {
      h.advanceNow(3_500)
      await h.dispatch({ text: 'Preparing summary' })
      expect(h.patchSpy).toHaveBeenCalledTimes(1)

      h.advanceNow(THROTTLE_MS)
      await vi.advanceTimersByTimeAsync(THROTTLE_MS)
      expect(h.patchSpy).toHaveBeenCalledTimes(2)
      expect(h.slot.meta.lastPatchedKey).toBe('Preparing summary\0')

      h.advanceNow(3_500)
      await h.dispatch({ text: 'Preparing summary' })
      await vi.advanceTimersByTimeAsync(THROTTLE_MS)
      expect(h.patchSpy).toHaveBeenCalledTimes(2)
    } finally {
      h.close()
    }
  })

  it('does not spend the retry budget on skipped patches so a subsequent rejection still retries', async () => {
    vi.useFakeTimers()
    const h = await createTestHarness(async () => 'sent')
    const dispatchReal = (text: string) =>
      dispatchLarkActivityPatch({
        turns: h.turnUi.turns,
        externalId: TEST_EXTERNAL_ID,
        event: { text },
        now: () => {
          return h.slot.startedAt + elapsed
        },
        patchThrottleMs: THROTTLE_MS,
        getClient: () => h.client,
        isWatching: () => true,
        patchCard: (c, appId, msgId, card) => patchLiveStatusCard(c, h.store, appId, msgId, card)
      })
    let elapsed = 0
    try {
      const releaseUpdate = acquireStatusCardUpdate(h.store, TEST_APP_ID, TEST_CARD_ID)

      // Two skipped patches while a status card update is held must neither queue retries nor burn budget.
      elapsed += 3_500
      await dispatchReal('Syncing draft')
      expect(h.raw.patchCardMessage).not.toHaveBeenCalled()
      expect(h.slot.meta.trailingPatchTimer).toBeUndefined()
      expect(h.slot.meta.failedPatchRetries).toBeUndefined()

      elapsed += 3_500
      await dispatchReal('Syncing draft')
      expect(h.raw.patchCardMessage).not.toHaveBeenCalled()
      expect(h.slot.meta.trailingPatchTimer).toBeUndefined()
      expect(h.slot.meta.failedPatchRetries).toBeUndefined()

      releaseUpdate()

      // A real rejection afterwards still retries on the throttle timer and succeeds.
      h.raw.patchCardMessage.mockRejectedValueOnce(new Error('429 rate limited'))
      elapsed += 3_500
      await dispatchReal('Syncing draft')
      expect(h.raw.patchCardMessage).toHaveBeenCalledTimes(1)
      expect(h.slot.meta.trailingPatchTimer).toBeDefined()

      elapsed += THROTTLE_MS
      await vi.advanceTimersByTimeAsync(THROTTLE_MS)
      expect(h.raw.patchCardMessage).toHaveBeenCalledTimes(2)
      expect(h.slot.meta.lastPatchedKey).toBe('Syncing draft\0')
      expect(h.slot.meta.failedPatchRetries).toBe(0)
    } finally {
      h.close()
    }
  })
})
