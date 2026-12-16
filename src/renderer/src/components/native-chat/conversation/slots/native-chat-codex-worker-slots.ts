import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  sessionWorkerIsRunning,
  type OrchestrationSessionWorker
} from '../../../../../../shared/orchestration-session-workers'
import { agentMessageTranscriptText } from '../../../../../../shared/agent-session/view/messages/agent-message-display-text'
import { successfulWorkerMailReport } from '../../../../../../shared/agent-session/view/messages/folded-mail-card'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from './native-chat-transcript-slots'
import { nativeChatMessageSlotHeight } from './native-chat-message-slot-height'
import { NATIVE_CHAT_ONE_LINE_ROW_PX } from '../../viewport/virtualization/native-chat-row-height-estimate'

export type NativeChatCodexWorkerStart = {
  worker: OrchestrationSessionWorker
  prompt: string
  receipt?: NativeChatMessage
  report?: { messageIds: string[]; subject: string; text: string }
}

export type NativeChatCodexWorkerSlotFields = { codexWorkerStarts?: NativeChatCodexWorkerStart[] }

export function nativeChatCodexReportText(
  report: NonNullable<NativeChatCodexWorkerStart['report']>,
  findActive: boolean
): string {
  return findActive ? `${report.subject}\n\n${report.text}` : report.text
}

type Placement = { index: number; turnKey: string | undefined }

function foldWorkerReport(
  message: NativeChatMessage,
  drawnWorkers: ReadonlyMap<string, NativeChatCodexWorkerStart>
): boolean {
  if (message.role !== 'user' || !message.from || message.queued) {
    return false
  }
  const report = successfulWorkerMailReport(
    message.blocks,
    message.from,
    message.shortened === true
  )
  const start = report && drawnWorkers.get(report.dispatchId)
  if (!report || !start || start.report) {
    return false
  }
  const { worker } = start
  const sender = message.from.senders.find(({ party }) => party.address === report.from)
  if (
    worker.state !== 'completed' ||
    worker.taskId !== report.taskId ||
    worker.runId !== report.runId ||
    message.mergedEvents?.some((event) => event.agentStartDispatchId !== report.dispatchId) ||
    !sender ||
    (sender.party.orcaSessionId !== worker.chatSessionId &&
      report.from !== worker.address &&
      report.from !== `dispatch:${worker.dispatchId}`)
  ) {
    return false
  }
  start.report = {
    messageIds: [message.id, ...(message.mergedEvents ?? []).map((event) => event.id)],
    subject: report.subject,
    text: report.text
  }
  return true
}

function placementAtTime(
  slots: readonly NativeChatTranscriptSlot[],
  worker: OrchestrationSessionWorker,
  historyWindow: boolean
): Placement | undefined {
  // An open dispatch can outlive the loaded tail. It has no loaded turn to attach to.
  const beforeWindow =
    !historyWindow && sessionWorkerIsRunning(worker) ? { index: 0, turnKey: undefined } : undefined
  let last: Placement | undefined
  for (const [index, slot] of slots.entries()) {
    if (slot.kind !== 'message' || slot.message.timestamp === null) {
      continue
    }
    if (slot.message.timestamp > worker.startedAt) {
      return last ? { index, turnKey: last.turnKey ?? slot.turnKey } : beforeWindow
    }
    last = { index: index + 1, turnKey: slot.turnKey ?? last?.turnKey }
  }
  // A search result ends at the match. Only the live tail may append a newer dispatch.
  return historyWindow ? undefined : (last ?? beforeWindow)
}

function rowForGroup(
  groupId: string,
  turnKey: string | undefined,
  starts: NativeChatCodexWorkerStart[],
  typography: NativeChatTranscriptSlotsInput['typography']
): NativeChatMessageSlot {
  const message: NativeChatMessage = {
    id: groupId,
    role: 'system',
    source: 'transcript',
    timestamp: starts[0]!.worker.startedAt,
    blocks: []
  }
  return {
    kind: 'message',
    message,
    turnKey,
    activeTurnIsWorking: false,
    trailingRun: false,
    receipt: undefined,
    status: undefined,
    folded: false,
    drawsMessage: true,
    turnFolds: false,
    turnDiff: undefined,
    codexWorkerStarts: starts,
    estimatedHeight: NATIVE_CHAT_ONE_LINE_ROW_PX * (typography?.spacingScale ?? 1)
  }
}

/** The dispatch roster includes adopted conversations and follow-ups even without a creation row. */
export function nativeChatCodexWorkerSlots(
  slots: NativeChatTranscriptSlot[],
  {
    messages,
    workers = [],
    showCodexWorkers,
    typography
  }: Pick<
    NativeChatTranscriptSlotsInput,
    'messages' | 'workers' | 'typography' | 'showCodexWorkers'
  >
): NativeChatTranscriptSlot[] {
  const explicit = new Map<string, NativeChatMessage>()
  const handoffs = new Map<string, NativeChatMessage>()
  for (const row of messages) {
    if (row.agentStartDispatchId) {
      explicit.set(row.agentStartDispatchId, row)
    } else if (row.agentHandoff) {
      const sender = row.from?.senders[0]
      const chat = sender?.party.orcaSessionId
      if (sender?.agent === 'codex' && chat) {
        handoffs.set(chat, row)
      }
    }
  }
  const codex = workers
    .filter(
      (worker) =>
        worker.chatSessionId &&
        (worker.agent === 'codex' ||
          (!worker.agent &&
            (handoffs.has(worker.chatSessionId) ||
              explicit.get(worker.dispatchId)?.from?.senders[0]?.agent === 'codex')))
    )
    .toSorted((a, b) => a.startedAt - b.startedAt)
  if (codex.length === 0) {
    return slots
  }
  const placementById = new Map<string, Placement>()
  let turnKey: string | undefined
  for (const [index, slot] of slots.entries()) {
    if (slot.kind === 'message') {
      turnKey = slot.turnKey ?? turnKey
      placementById.set(slot.message.id, { index, turnKey })
    }
  }
  const groups = new Map<string, { placement: Placement; starts: NativeChatCodexWorkerStart[] }>()
  const drawnWorkers = new Map<string, NativeChatCodexWorkerStart>()
  const replaced = new Set<string>()
  for (const worker of codex) {
    const start = explicit.get(worker.dispatchId)
    const timed =
      start && placementById.has(start.id)
        ? undefined
        : placementAtTime(slots, worker, showCodexWorkers === 'history')
    const handoff = handoffs.get(worker.chatSessionId!)
    const handoffPlacement = handoff && placementById.get(handoff.id)
    // Launch facts can be thread-scoped, and Dispatch start times can have second precision.
    const matchesHandoff =
      handoff &&
      !replaced.has(handoff.id) &&
      handoffPlacement &&
      ((handoffPlacement.turnKey !== undefined && handoffPlacement.turnKey === timed?.turnKey) ||
        (handoff.timestamp !== null && Math.abs(handoff.timestamp - worker.startedAt) < 1_000))
    const receipt = start ?? (matchesHandoff ? handoff : undefined)
    const receiptPlacement = receipt && placementById.get(receipt.id)
    const placement = receiptPlacement ?? timed
    if (!placement) {
      continue
    }
    const found = receipt && receiptPlacement && !receipt.mergedEvents?.length ? receipt : undefined
    if (found) {
      replaced.add(found.id)
    }
    const groupId = `codex-workers:${placement.turnKey ?? worker.dispatchId}`
    const prompt = start ? agentMessageTranscriptText(start.blocks, start.from) : ''
    const entry = { worker, prompt, receipt: found }
    drawnWorkers.set(worker.dispatchId, entry)
    const group = groups.get(groupId)
    if (group) {
      group.starts.push(entry)
    } else {
      groups.set(groupId, { placement, starts: [entry] })
    }
  }
  if (groups.size === 0) {
    return slots
  }
  const insertions = new Map<number, NativeChatMessageSlot[]>()
  for (const [id, { placement, starts }] of groups) {
    const at = insertions.get(placement.index) ?? []
    at.push(rowForGroup(id, placement.turnKey, starts, typography))
    insertions.set(placement.index, at)
  }
  const result: NativeChatTranscriptSlot[] = []
  for (const [index, slot] of slots.entries()) {
    result.push(...(insertions.get(index) ?? []))
    if (
      slot.kind !== 'message' ||
      (!replaced.has(slot.message.id) &&
        !(slot.drawsMessage && foldWorkerReport(slot.message, drawnWorkers)))
    ) {
      result.push(slot)
    } else if (slot.status || slot.receipt || slot.turnDiff || slot.openedPullRequests) {
      const rest = { ...slot, drawsMessage: false, folded: true }
      result.push({
        ...rest,
        estimatedHeight: nativeChatMessageSlotHeight(rest.message, rest, typography)
      })
    }
  }
  result.push(...(insertions.get(slots.length) ?? []))
  return result
}

export function codexWorkerTranscriptMode(
  agent: string,
  subagentId: string | null,
  returnToLive: (() => void) | undefined
): 'history' | 'live' | undefined {
  if (agent === 'claude' && subagentId === null) {
    return returnToLive ? 'history' : 'live'
  }
  return undefined
}
