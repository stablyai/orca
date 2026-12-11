import { describe, expect, it } from 'vitest'
import { isBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { dismissAcpBackgroundTasks } from './acp-structured-child-stop'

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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test exercises the helper's lane use only
  const session = { lane, fence: FENCE } as unknown as AcpStructuredChild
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

describe('dismissing an ACP background shell', () => {
  it('settles only a running shell of this fence, so it leaves the running count', () => {
    const h = createTranslator()
    launchRunningShell(h)
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])

    expect(dismissAcpBackgroundTasks(h.session, { fence: FENCE + 1, taskIds: ['sh_1'] })).toBe(
      false
    )
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])

    expect(dismissAcpBackgroundTasks(h.session, { fence: FENCE, taskIds: ['sh_1'] })).toBe(true)
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.applied.flatMap((event) => blocks(event))).toContainEqual(
      expect.objectContaining({ taskId: 'sh_1', state: 'unverifiable' })
    )

    // Settled once: a second press neither repeats the row nor counts as dismissed work.
    expect(dismissAcpBackgroundTasks(h.session, { fence: FENCE, taskIds: ['sh_1'] })).toBe(false)
  })
})

function blocks(event: ProviderTimelineEvent) {
  return event.type === 'item.update' && event.body.kind === 'message'
    ? event.body.blocks.filter(isBackgroundTaskBlock)
    : []
}
