import { createLegacyProviderTimelineIdentityScheme } from '../../../native-chat/agent-session-timeline/provider-timeline-identity'
import {
  providerKey,
  ProviderTimelineRows
} from '../../../native-chat/agent-session-timeline/provider-timeline-rows'
import { backgroundTaskBlocks } from '#shared/native-chat/input/task-lists/native-chat-background-task-row'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import {
  ACP_NON_STOPPABLE_SUBAGENT_WORK,
  ACP_WAKE_TASK_WORK
} from '../../process/acp-relay-work-markers'
import type { AcpStructuredChild } from '../children/acp-structured-child'

/** Saved rows read at once; every carried task is read, in batches of this many. */
const READ_BATCH = 16

/**
 * Background tasks (and subagents) still running when the earlier app quit: their turns ended, so their starts
 * were acked and won't replay. Before output is let through, each is restated from its saved row,
 * and published as running (not unavailable), and a call Orca made it of reports to it again: the
 * call's final update settles the task instead of replacing the closed call row. No row is written.
 */
export async function carryKeptAcpBackgroundWork(
  child: AcpStructuredChild,
  agent: AgentType
): Promise<void> {
  const { kept } = child.connection
  // One that ended while Orca was closed is restated too: its replayed end then settles the row.
  const carried = (group: string) =>
    kept ? [...kept.openWork(group), ...kept.openWork(group, true)] : []
  const wakeTaskIds = new Set(carried(ACP_WAKE_TASK_WORK))
  const taskIds = [...new Set([...carried('task'), ...wakeTaskIds])]
  const translator = child.lane?.translator
  const subagentIds = carried('subagent')
  if (translator && subagentIds.length > 0) {
    // The host keeps each subagent's record; this run's evidence keeps it (and the agent) live.
    const nonStoppableIds = new Set(carried(ACP_NON_STOPPABLE_SUBAGENT_WORK))
    const join = { thread: translator.providerSessionId }
    const working = subagentIds.map((id) => ({
      id,
      state: 'working' as const,
      ...(nonStoppableIds.has(id) ? { stoppable: false as const } : {})
    }))
    child.lane?.apply(translator.subagents.translate(working, join, Date.now()))
    translator.children.carryRunning(
      (kept?.openWork('subagent') ?? []).filter((id) => !nonStoppableIds.has(id))
    )
  }
  const history = child.events?.journalHistory?.()
  if (!translator || !history) {
    return
  }
  const namespace = translator.providerSessionId
  const rows = new ProviderTimelineRows({
    scheme: createLegacyProviderTimelineIdentityScheme({ agent, sessionId: child.sessionId }),
    generation: '',
    namespace
  })
  const read = (key: string) => {
    const { itemId } = rows.item('item', providerKey(key), namespace)
    return history.readInOrder((reads) => reads.itemDetail(itemId)).catch(() => null)
  }
  if (taskIds.length > 0) {
    const lastTurn = await history.reads.newestTurn().catch(() => null)
    // An open turn is activity now, however long ago it began.
    const lastTurnAt =
      lastTurn?.state === 'running'
        ? Date.now()
        : (lastTurn?.completedAt ?? lastTurn?.startedAt ?? 0)
    for (let at = 0; at < taskIds.length; at += READ_BATCH) {
      const batch = taskIds.slice(at, at + READ_BATCH)
      const taskRows = await Promise.all(batch.map((id) => read(`background-task:${id}`)))
      const rowBlocks = taskRows.map((row) => ({
        row,
        blocks: row?.body.kind === 'message' ? backgroundTaskBlocks(row.body.blocks) : []
      }))
      const spawnToolIds = [
        ...new Set(
          rowBlocks.flatMap(({ blocks }) =>
            blocks.flatMap((block) =>
              block.parentToolUseId === block.taskId ? [block.taskId] : []
            )
          )
        )
      ]
      const toolNames = new Map<string, string>()
      if (spawnToolIds.length > 0) {
        const toolRows = await Promise.all(spawnToolIds.map((id) => read(`tool:${id}`)))
        for (let i = 0; i < spawnToolIds.length; i++) {
          const toolRow = toolRows[i]
          if (toolRow?.body.kind === 'tool-call') {
            toolNames.set(spawnToolIds[i]!, toolRow.body.name)
          }
        }
      }
      for (const { row, blocks } of rowBlocks) {
        // Carry resumes the saved silence deadline; a fresh clock here would extend it on every reattach.
        const resumedAt = Math.max(lastTurnAt, row?.observedAt ?? 0) || Date.now()
        for (const live of blocks.map((block) =>
          translator.backgroundTasks.restate(
            block,
            namespace,
            wakeTaskIds.has(block.taskId),
            resumedAt,
            // Orca inferred these pins at turn end, so they stay out of live child work as before.
            wakeTaskIds.has(block.taskId) && !child.spec.dialect?.detachedCallsReportNoEnd,
            toolNames.get(block.taskId)
          )
        )) {
          if (live) {
            child.lane?.publishChildWork(live)
          }
        }
      }
    }
  }
  if (child.spec.dialect?.wakeSettlesBackgroundTasks === true) {
    // The daemon no longer lists an expired shell as open; its saved row still names the receipt.
    const expired = await history.reads
      .acpBackgroundTasks({ agent, namespace, thread: namespace })
      .catch(() => [])
    for (const item of expired) {
      const blocks = item.body.kind === 'message' ? backgroundTaskBlocks(item.body.blocks) : []
      for (const block of blocks) {
        translator.backgroundTasks.restate(block, namespace)
      }
    }
  }
}
