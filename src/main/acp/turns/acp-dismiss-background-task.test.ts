import { describe, expect, it } from 'vitest'
import { isBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { stopAcpChildren } from './acp-structured-child-stop'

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
  const session = { lane, fence: FENCE } as unknown as AcpStructuredSession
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
  it('settles only a running shell of this fence, so it leaves the running count', async () => {
    const h = createTranslator()
    launchRunningShell(h)
    const dismiss = (fence: number) => stopAcpChildren(h.session, fence, [HANDLE], undefined, true)
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])

    await expect(dismiss(FENCE + 1)).resolves.toEqual({ cancelled: false })
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])

    await expect(dismiss(FENCE)).resolves.toEqual({ cancelled: true })
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.applied.flatMap((event) => blocks(event))).toContainEqual(
      expect.objectContaining({ taskId: 'sh_1', state: 'unverifiable' })
    )

    // Settled once: a second press neither repeats the row nor counts as dismissed work.
    await expect(dismiss(FENCE)).resolves.toEqual({ cancelled: false })
  })
})

function blocks(event: ProviderTimelineEvent) {
  return event.type === 'item.update' && event.body.kind === 'message'
    ? event.body.blocks.filter(isBackgroundTaskBlock)
    : []
}
