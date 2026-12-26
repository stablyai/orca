import type {
  AgentJournalBoundedPayload,
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalResolution,
  AgentJournalTurnLifecycle
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock } from '../../../../shared/native-chat/native-chat-types'
import type { AgentJournalOrcaCardItem } from '../../../../shared/agent-journal-orca-card-items'
import { agentJournalLinkageFields } from '../../../../shared/agent-session/journal/agent-session-journal-producer'
import { clampUtf8TextPrefix } from '../../../../shared/text/utf8-byte-limits'
import { journalItemOutputPreview } from '../output/journal-stored-output'

/** UTF-8 JSON ceiling of one preview item: the smallest clean multiple holding a writer-valid status
 *  row with three maximum-length keys. */
export const JOURNAL_PREVIEW_ITEM_MAX_BYTES = 96 * 1024

/** The kinds a preview covers: every kind but Orca's cards, which have no preview. */
export type JournalPreviewKind = Exclude<
  AgentJournalItemBody['kind'],
  AgentJournalOrcaCardItem['kind']
>

/**
 * A row within `JOURNAL_PREVIEW_ITEM_MAX_BYTES` comes whole but for stored-output markers (read as
 * their inline previews) and any unjoined text tail, without `shortened`. Every larger row is a
 * `shortened: true` skeleton keeping ids, kinds, linkage, position, turn facts and a status row's
 * presentation and context clear; optional ids it does not need may be dropped, and a skeleton whose
 * required identifiers alone pass the ceiling stays past it. Its revision is the whole item's, but
 * its body is not: read the item whole to compare, copy or save a body.
 */
export type JournalPreviewItem = AgentJournalRenderItem

export type JournalPreviewProjection = {
  item: JournalPreviewItem
  /** UTF-8 length of `JSON.stringify(item)`. */
  bytes: number
}

function utf8JsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

/**
 * One stored row of a preview kind as a preview (see `JournalPreviewItem`), at `tailRevision` when
 * an unjoined text tail saved it past its payload's revision.
 */
export function projectJournalPreviewRow(json: string, tailRevision = 0): JournalPreviewProjection {
  const item: AgentJournalRenderItem = JSON.parse(json)
  item.revision = Math.max(item.revision, tailRevision)
  if (
    json.length <= JOURNAL_PREVIEW_ITEM_MAX_BYTES &&
    Buffer.byteLength(json, 'utf8') <= JOURNAL_PREVIEW_ITEM_MAX_BYTES
  ) {
    const preview = journalItemOutputPreview(item)
    // Measured as emitted: re-serializing can grow a row (1e21 reads back as 1e+21).
    const bytes = utf8JsonBytes(preview)
    if (bytes <= JOURNAL_PREVIEW_ITEM_MAX_BYTES) {
      return { item: preview, bytes }
    }
  }
  const skeleton = journalPreviewSkeleton(item)
  return { item: skeleton, bytes: utf8JsonBytes(skeleton) }
}

/** Any row as the `shortened: true` skeleton a too-large preview gets, whatever its size. */
export function journalPreviewSkeleton(item: AgentJournalRenderItem): JournalPreviewItem {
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
    body: skeletonBody(item.body),
    shortened: true
  }
}

function skeletonBody(body: AgentJournalItemBody): AgentJournalItemBody {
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
    case 'agent-handoff':
    case 'agent-start':
    case 'automation-run-not-started':
    case 'automation-saved':
    case 'bot-item-note':
    case 'tool-added':
    case 'wait-ended':
      // Orca's cards have no preview: `JournalItemKindsSelection` keeps them out of preview visits.
      return body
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
