import { describe, expect, it } from 'vitest'
import { isBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS } from '../timeline/acp-tool-background-handoff'
import { acpChildStopCapabilities, stopAcpChildren } from './acp-structured-child-stop'

const SESSION = 'oc-session-1'
const FENCE = 7

function createTranslator() {
  const translator = new AcpTimelineTranslator({
    sessionId: SESSION,
    dialect: acpLaunchSpecFor('opencode2')!.dialect
  })
  const applied: ProviderTimelineEvent[] = []
  const lane = {
    translator,
    apply: (events: readonly ProviderTimelineEvent[]) => void applied.push(...events)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test exercises the helper's lane and readiness fields only
  const session = {
    lane,
    turns: {},
    journalClosed: null,
    fence: FENCE
  } as unknown as AcpStructuredSession & AcpStructuredChild
  const update = (body: Record<string, unknown>, at: number) =>
    translator.notification('session/update', { sessionId: SESSION, update: body }, at)
  return { translator, applied, session, update }
}

function launchRunningShell(
  h: ReturnType<typeof createTranslator>,
  toolCallId = 'call_bg',
  shellId = 'sh_1'
) {
  h.translator.openPrompt('msg-1', 10)
  h.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId,
      title: 'shell',
      kind: 'execute',
      status: 'in_progress',
      rawInput: { command: 'sleep 120', background: true }
    },
    11
  )
  h.update(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      status: 'completed',
      rawOutput: { metadata: { status: 'running', shellID: shellId } }
    },
    12
  )
}

// The renderer names the shell by the child-work handle the host published for it.
const HANDLE = 'acp-task:sh_1'

describe('dismissing an ACP background shell', () => {
  it('settles only a running shell of this fence, stamps settledAt, and ignores non-task handles', async () => {
    const h = createTranslator()
    launchRunningShell(h)
    const dismiss = (fence: number, taskIds: readonly string[] = [HANDLE], at = 500) =>
      stopAcpChildren(h.session, { fence, taskIds, dismiss: true }, () => at)
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])

    await expect(dismiss(FENCE + 1)).resolves.toEqual({ cancelled: false })
    await expect(dismiss(FENCE, ['subagent-1'])).resolves.toEqual({ cancelled: false })
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])

    await expect(dismiss(FENCE, [HANDLE], 500)).resolves.toEqual({ cancelled: true })
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.applied.flatMap((event) => blocks(event))).toContainEqual(
      expect.objectContaining({ taskId: 'sh_1', state: 'unverifiable', settledAt: 500 })
    )

    // Settled once: a second press neither repeats the row nor counts as dismissed work.
    await expect(dismiss(FENCE)).resolves.toEqual({ cancelled: false })
  })

  it('settles a handed-off shell and still accepts a later provider completion', async () => {
    const h = createTranslator()
    h.translator.openPrompt('msg-1', 10)
    h.update(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_bg',
        title: 'shell',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'sleep 120', background: true }
      },
      11
    )
    h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 20)
    h.update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_bg',
        status: 'completed',
        rawOutput: { metadata: { status: 'running', shellID: 'sh_1' } }
      },
      30
    )
    expect(h.translator.backgroundTasks.runningIds).toEqual(['call_bg'])

    await expect(
      stopAcpChildren(
        h.session,
        { fence: FENCE, taskIds: ['acp-task:call_bg'], dismiss: true },
        () => 400
      )
    ).resolves.toEqual({ cancelled: true })
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.applied.flatMap((event) => blocks(event))).toContainEqual(
      expect.objectContaining({ taskId: 'call_bg', state: 'unverifiable', settledAt: 400 })
    )

    // A later real exit via the aliased shellID still replaces provisional unverifiable with done.
    const late = h.update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_poll',
        status: 'completed',
        rawOutput: { metadata: { status: 'completed', exit: 0, shellID: 'sh_1' } }
      },
      500
    )
    expect(late.flatMap((event) => blocks(event))).toContainEqual(
      expect.objectContaining({ taskId: 'call_bg', state: 'done', settledAt: 500 })
    )
  })

  it('dismisses immediately during an active hold and leaves nothing for expiry to settle', async () => {
    const h = createTranslator()
    launchRunningShell(h)
    expect(h.translator.backgroundTasks.wakePinnedIds).toEqual(['sh_1'])

    // The hold would renew through an active chat, but a manual dismiss settles now.
    h.translator.backgroundTasks.touchWakePinned(30_000)
    await expect(
      stopAcpChildren(h.session, { fence: FENCE, taskIds: [HANDLE], dismiss: true }, () => 500)
    ).resolves.toEqual({ cancelled: true })
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.translator.backgroundTasks.wakePinnedIds).toEqual([])
    const appliedAfterDismiss = h.applied.length

    h.translator.backgroundTasks.touchWakePinned(60_000)
    expect(
      h.translator.backgroundTasks.expireWakePinned(
        30_000 + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS + 1,
        SESSION
      )
    ).toEqual([])
    expect(h.applied.length).toBe(appliedAfterDismiss)
    await expect(
      stopAcpChildren(h.session, { fence: FENCE, taskIds: [HANDLE], dismiss: true }, () => 600)
    ).resolves.toEqual({ cancelled: false })
  })

  it('lets expiry settle the hold once and makes a later dismiss a no-op', async () => {
    const h = createTranslator()
    launchRunningShell(h)
    const expiresAt = 12 + UNVERIFIABLE_BACKGROUND_IDLE_HOLD_MS

    expect(h.translator.backgroundTasks.expireWakePinned(expiresAt - 1, SESSION)).toEqual([])
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])

    const expired = h.translator.backgroundTasks.expireWakePinned(expiresAt, SESSION)
    expect(expired.flatMap((event) => blocks(event))).toContainEqual(
      expect.objectContaining({ taskId: 'sh_1', state: 'unverifiable', settledAt: expiresAt })
    )
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.translator.backgroundTasks.wakePinnedIds).toEqual([])
    h.translator.backgroundTasks.touchWakePinned(60_000 + expiresAt)
    const appliedAfterExpiry = h.applied.length

    await expect(
      stopAcpChildren(
        h.session,
        { fence: FENCE, taskIds: [HANDLE], dismiss: true },
        () => expiresAt
      )
    ).resolves.toEqual({ cancelled: false })
    expect(h.applied.length).toBe(appliedAfterExpiry)
  })

  it('still revises a dismissed direct shell receipt to a late done or blocked outcome', async () => {
    for (const [exit, state] of [
      [0, 'done'],
      [1, 'blocked']
    ] as const) {
      const h = createTranslator()
      launchRunningShell(h)
      await expect(
        stopAcpChildren(h.session, { fence: FENCE, taskIds: [HANDLE], dismiss: true }, () => 500)
      ).resolves.toEqual({ cancelled: true })

      const late = h.update(
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call_poll',
          status: 'completed',
          rawOutput: { metadata: { status: 'completed', exit, shellID: 'sh_1' } }
        },
        900
      )
      expect(late.flatMap((event) => blocks(event))).toContainEqual(
        expect.objectContaining({ taskId: 'sh_1', state, settledAt: 900 })
      )
    }
  })

  it('advertises local dismissal only once the ACP child is ready', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests readiness check only
    const starting = {
      lane: null,
      turns: null,
      journalClosed: null
    } as unknown as AcpStructuredChild
    expect(acpChildStopCapabilities(starting)?.supportsDismiss).toBe(false)

    const h = createTranslator()
    expect(acpChildStopCapabilities(h.session)?.supportsDismiss).toBe(true)
  })
})

function blocks(event: ProviderTimelineEvent) {
  return event.type === 'item.update' && event.body.kind === 'message'
    ? event.body.blocks.filter(isBackgroundTaskBlock)
    : []
}
