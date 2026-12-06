import type {
  AgentJournalBoundedPayload,
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalResolution,
  AgentJournalTurnLifecycle
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock } from '../../../shared/native-chat/native-chat-types'
import type { AgentJournalOrcaCardItem } from '../../../shared/agent-journal-orca-card-items'
import { agentJournalLinkageFields } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import { clampUtf8TextPrefix } from '../../../shared/text/utf8-byte-limits'
import { journalItemOutputPreview } from './journal-stored-output'

/** UTF-8 JSON ceiling of one preview item: the smallest clean multiple holding a writer-valid status
 *  row with three maximum-length keys. */
export const JOURNAL_PREVIEW_ITEM_MAX_BYTES = 96 * 1024

/** The kinds a preview covers: every kind but Orca's cards, which have no preview. */
export type JournalPreviewKind = Exclude<
  AgentJournalItemBody['kind'],
  AgentJournalOrcaCardItem['kind']
>
const JOURNAL_PREVIEW_KINDS: Record<JournalPreviewKind, true> = {
  message: true,
  'tool-call': true,
  diff: true,
  approval: true,
  question: true,
  status: true,
  turn: true
}
type JournalPreviewBody = Extract<AgentJournalItemBody, { kind: JournalPreviewKind }>

/**
 * NON-CANONICAL. A row within `JOURNAL_PREVIEW_ITEM_MAX_BYTES` comes whole but for stored-output
 * markers (read as their inline previews) and any unjoined text tail, without `shortened`. Every
 * larger row is a `shortened: true` skeleton keeping ids, kinds, linkage, position, turn facts and a
 * status row's presentation and context clear; optional ids it does not need may be dropped. A skeleton whose required identifiers alone pass
 * the ceiling keeps them all and stays past it. Never use a preview's revision or body as a commit
 * dependency, an expected item, or a copied or saved body: read the item whole for those.
 */
export type JournalPreviewItem = AgentJournalRenderItem

export type JournalPreviewProjection = {
  item: JournalPreviewItem
  /** UTF-8 length of `JSON.stringify(item)`. */
  bytes: number
  /** Over the ceiling even as a skeleton (its identifiers alone are that long): its page holds
   *  only it, and the page reading it warns. */
  alone: boolean
}

function isJournalPreviewBody(body: AgentJournalItemBody): body is JournalPreviewBody {
  return Object.hasOwn(JOURNAL_PREVIEW_KINDS, body.kind)
}

function utf8JsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

/**
 * One stored row as a preview of at most `JOURNAL_PREVIEW_ITEM_MAX_BYTES` (98,304 B). A row that fits
 * comes back whole, stored-output markers stripped (no `shortened`). A larger one becomes a
 * structural skeleton marked `shortened: true`: every text is emptied and only required structural
 * fields stay, so optional ids (a tool's `callId`, a block's `parentToolUseId`) may be dropped. The
 * exception: a skeleton whose required identifiers alone pass the ceiling comes back `alone`, past it.
 */
export function projectJournalPreviewRow(json: string): JournalPreviewProjection {
  const item: AgentJournalRenderItem = JSON.parse(json)
  const { body } = item
  if (!isJournalPreviewBody(body)) {
    throw new Error(`journal preview read a ${body.kind} row; only non-card kinds have previews`)
  }
  if (
    json.length <= JOURNAL_PREVIEW_ITEM_MAX_BYTES &&
    Buffer.byteLength(json, 'utf8') <= JOURNAL_PREVIEW_ITEM_MAX_BYTES
  ) {
    const preview = journalItemOutputPreview(item)
    // Measured as emitted: re-serializing can grow a row (1e21 reads back as 1e+21).
    const bytes = utf8JsonBytes(preview)
    if (bytes <= JOURNAL_PREVIEW_ITEM_MAX_BYTES) {
      return { item: preview, bytes, alone: false }
    }
  }
  return skeletonProjection(item, body)
}

function skeletonProjection(
  item: AgentJournalRenderItem,
  body: JournalPreviewBody
): JournalPreviewProjection {
  const skeleton = skeletonItem(item, skeletonBody(body))
  const bytes = utf8JsonBytes(skeleton)
  if (bytes <= JOURNAL_PREVIEW_ITEM_MAX_BYTES) {
    return { item: skeleton, bytes, alone: false }
  }
  // Only the background-task block naming this row's own task decides its subagent section.
  const narrowed =
    skeleton.body.kind === 'message'
      ? skeletonItem(item, {
          ...skeleton.body,
          blocks: skeleton.body.blocks.filter(
            (block) => block.type !== 'background-task' || block.taskId === item.agentId
          )
        })
      : skeleton
  const narrowedBytes = narrowed === skeleton ? bytes : utf8JsonBytes(narrowed)
  if (narrowedBytes <= JOURNAL_PREVIEW_ITEM_MAX_BYTES) {
    return { item: narrowed, bytes: narrowedBytes, alone: false }
  }
  // Refusing would fail every visit of the chat; identifiers are never cut, so it goes alone.
  return { item: narrowed, bytes: narrowedBytes, alone: true }
}

function skeletonItem(item: AgentJournalRenderItem, body: JournalPreviewBody): JournalPreviewItem {
  return {
    itemId: item.itemId,
    revision: item.revision,
    sequence: item.sequence,
    ...(item.sequenceIndex === undefined ? {} : { sequenceIndex: item.sequenceIndex }),
    observedAt: item.observedAt,
    ...(item.recovered === undefined ? {} : { recovered: item.recovered }),
    ...(item.recoveredAt === undefined ? {} : { recoveredAt: item.recoveredAt }),
    ...(item.turnScope === undefined ? {} : { turnScope: item.turnScope }),
    ...agentJournalLinkageFields(item),
    body,
    shortened: true
  }
}

function skeletonBody(body: JournalPreviewBody): JournalPreviewBody {
  switch (body.kind) {
    case 'message':
      return {
        kind: body.kind,
        role: body.role,
        blocks: body.blocks.flatMap(skeletonBlock),
        ...(body.state === undefined ? {} : { state: body.state }),
        ...(body.sentAs === undefined ? {} : { sentAs: body.sentAs })
      }
    case 'tool-call':
      return {
        kind: body.kind,
        name: clampUtf8TextPrefix(body.name, 64),
        input: null,
        state: body.state,
        ...(body.endedAs === undefined ? {} : { endedAs: body.endedAs }),
        ...(body.output ? { output: emptiedPayload(body.output) } : {})
      }
    case 'diff':
      return { kind: body.kind, path: '', patch: emptiedPayload(body.patch) }
    case 'approval':
      return {
        kind: body.kind,
        title: '',
        detail: null,
        options: [],
        resolution: skeletonResolution(body.resolution)
      }
    case 'question':
      return {
        kind: body.kind,
        question: '',
        options: [],
        resolution: skeletonResolution(body.resolution)
      }
    case 'status':
      return {
        kind: body.kind,
        text: '',
        ...(body.presentation === undefined
          ? {}
          : { presentation: clampUtf8TextPrefix(body.presentation, 64) }),
        ...(body.contextClear === undefined
          ? {}
          : {
              contextClear: {
                operationId: body.contextClear.operationId,
                afterFence: body.contextClear.afterFence,
                clearedAt: body.contextClear.clearedAt
              }
            }),
        ...(body.turnLifecycle ? { turnLifecycle: skeletonTurn(body.turnLifecycle) } : {})
      }
    case 'turn':
      return { kind: body.kind, ...skeletonTurn(body) }
  }
}

/** Subagent and background-task blocks decide a row's section and roster; other blocks are text. */
function skeletonBlock(block: NativeChatBlock): NativeChatBlock[] {
  if (block.type === 'subagent') {
    return [
      {
        type: block.type,
        id: block.id,
        label: '',
        state: block.state,
        groupId: block.groupId,
        ...(block.parentId === undefined ? {} : { parentId: block.parentId })
      }
    ]
  }
  if (block.type === 'background-task') {
    return [
      { type: block.type, taskId: block.taskId, kind: block.kind, label: '', state: block.state }
    ]
  }
  return []
}

/** Original size and digest, never recomputed: they name the whole text the head was cut from. */
function emptiedPayload(payload: AgentJournalBoundedPayload): AgentJournalBoundedPayload {
  return { head: '', byteLength: payload.byteLength, digest: payload.digest, truncated: true }
}

function skeletonResolution(resolution: AgentJournalResolution): AgentJournalResolution {
  return {
    state: resolution.state,
    selectedOptionId: null,
    resolvedBy: null,
    resolvedAt: resolution.resolvedAt
  }
}

function skeletonTurn(turn: AgentJournalTurnLifecycle): AgentJournalTurnLifecycle {
  return {
    turnId: turn.turnId,
    state: turn.state,
    ...(turn.providerTurnId === undefined ? {} : { providerTurnId: turn.providerTurnId }),
    ...(turn.userItemId === undefined ? {} : { userItemId: turn.userItemId })
  }
}
