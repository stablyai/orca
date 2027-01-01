import { deliveredPluginServer } from '../../../mcp-servers/session-host-mcp-delivery'
import { rawMcpToolIdentity } from '#shared/native-chat/tools/native-chat-tool-identity'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { JOURNAL_TOOL_OUTPUT_CAP_BYTES } from '../../agent-session-journal/output/journal-tool-output-cap'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { estimateStructuredAgentSessionItemBytes } from './structured-agent-session-event-sink-estimate'
import type {
  StructuredAgentSessionItemAppendOptions,
  StructuredAgentSessionEventSink
} from './structured-agent-session-event-sink'
import { structuredAgentSessionJournalAppendOptions } from './structured-agent-session-journal-append-options'
import type { StructuredAgentSessionSinkQueue } from './structured-agent-session-event-sink-queue'
import type { JournalTimelineItemResolution } from '../../agent-session-journal/writing/journal-timeline-resolution'
import type { JournalStepOutcome } from '../../agent-session-journal/writing/journal-writer-step'

function withDeliveredPlugin(sessionId: string, body: AgentJournalItemBody) {
  if (body.kind !== 'tool-call') {
    return body
  }
  const identity = rawMcpToolIdentity(body.name, body.mcpIdentity)
  const plugin = identity && deliveredPluginServer(sessionId, identity.server)
  return identity && plugin ? { ...body, mcpIdentity: { ...identity, plugin } } : body
}

/** The writer resolves each item at its queue position, seeing prior writes and no later ones. */
export function createStructuredAgentSessionResolvedAppend(
  queue: StructuredAgentSessionSinkQueue,
  sessionId: string
): Required<
  Pick<
    StructuredAgentSessionEventSink,
    | 'tryAppendResolvedItem'
    | 'tryAppendResolvedItemAndPublish'
    | 'tryReviseResolvedItem'
    | 'tryReviseResolvedItemAndPublish'
    | 'tryAppendLifecycleTransition'
  >
> {
  const revise = (
    reservedBytes: number,
    resolution: JournalTimelineItemResolution,
    options: StructuredAgentSessionItemAppendOptions,
    publish: boolean,
    onOutcome?: (outcome: JournalStepOutcome) => void
  ) => {
    if (
      !options.agentId &&
      (resolution.kind === 'guarded-item' ||
        resolution.kind === 'literal' ||
        resolution.kind === 'literal-if-present') &&
      resolution.identity.provider !== 'legacy'
    ) {
      const body = withDeliveredPlugin(sessionId, resolution.body)
      if (body !== resolution.body) {
        resolution = { ...resolution, body }
        reservedBytes = Math.max(
          reservedBytes,
          estimateStructuredAgentSessionItemBytes(resolution.identity, body)
        )
      }
    }
    // Only the SQL writer needs space for retained text. This can give the request its own transaction.
    const retained =
      resolution.kind === 'codex-kept-tool' &&
      resolution.body.kind === 'tool-call' &&
      (!resolution.body.output ||
        resolution.body.exitCode != null ||
        resolution.body.state === 'failed') &&
      !resolution.body.mcpApp
    const admission = queue.submit({
      bytes: reservedBytes,
      steps: (bound) => [
        {
          kind: 'resolved-item',
          reservedBytes: reservedBytes + (retained ? 6 * JOURNAL_TOOL_OUTPUT_CAP_BYTES : 0),
          resolution,
          options: structuredAgentSessionJournalAppendOptions(bound.fence, options)
        }
      ],
      onResolved: (result) => {
        const outcome = result.outcomes[0]
        if (outcome) {
          onOutcome?.(outcome)
        }
      }
    })
    if (admission.accepted && publish) {
      return queue.submit({ bytes: 1, publicationKey: 'publish', run: (bound) => bound.publish() })
    }
    return admission
  }

  const identityOnly =
    (publish: boolean): NonNullable<StructuredAgentSessionEventSink['tryAppendResolvedItem']> =>
    (identitySizeBound, resolution, options) =>
      revise(
        estimateStructuredAgentSessionItemBytes(identitySizeBound, resolution.body),
        resolution,
        options,
        publish
      )
  return {
    tryAppendResolvedItem: identityOnly(false),
    tryAppendResolvedItemAndPublish: identityOnly(true),
    tryReviseResolvedItem: (reservedBytes, resolution, options, onOutcome) =>
      revise(reservedBytes, resolution, options, false, onOutcome),
    tryReviseResolvedItemAndPublish: (reservedBytes, resolution, options, onOutcome) =>
      revise(reservedBytes, resolution, options, true, onOutcome),
    tryAppendLifecycleTransition: (identitySizeBound, resolution, options) =>
      revise(
        estimateStructuredAgentSessionItemBytes(identitySizeBound, resolution.choice.body),
        resolution,
        options,
        true
      )
  }
}

// One batch's committed rows, indexed once however many of its saves ask.
const committedRows = new WeakMap<
  readonly AgentJournalRenderItem[],
  Map<string, AgentJournalRenderItem>
>()

function committedRow(items: readonly AgentJournalRenderItem[], itemId: string) {
  let rows = committedRows.get(items)
  if (!rows) {
    rows = new Map(items.map((item) => [item.itemId, item]))
    committedRows.set(items, rows)
  }
  return rows.get(itemId)
}

/** One provider item; `onCommitted` receives the row as written. */
export function createStructuredAgentSessionItemAppend(
  queue: StructuredAgentSessionSinkQueue,
  sessionId: string
): NonNullable<StructuredAgentSessionEventSink['tryAppendItem']> {
  return (identity, body, options, onCommitted) => {
    if (!options.agentId && identity.provider !== 'legacy') {
      body = withDeliveredPlugin(sessionId, body)
    }
    const reservedBytes = estimateStructuredAgentSessionItemBytes(identity, body)
    const itemId = onCommitted && agentJournalItemKey(identity)
    return queue.submit({
      bytes: reservedBytes,
      steps: (bound) => [
        {
          kind: 'item',
          identity,
          body,
          reservedBytes,
          options: structuredAgentSessionJournalAppendOptions(bound.fence, options)
        }
      ],
      ...(onCommitted
        ? {
            onResolved: (result) => {
              const item = result.items && itemId && committedRow(result.items, itemId)
              if (item && result.cursor) {
                onCommitted(item, result.cursor.epoch)
              }
            }
          }
        : {})
    })
  }
}
