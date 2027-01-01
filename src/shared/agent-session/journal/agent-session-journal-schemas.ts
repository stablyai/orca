// Validate replayed JSON deeply before unguarded reducers/renderers read it; malformed rows fail load without deletion.
// Extend with keys, open-union tags or a new row v; never tighten existing types/bounds/closed sets.
// Unknown keys and string vocabularies survive; unknown bodies/blocks/goals/subjects remain undrawn and writable.
// Unreadable context usage alone is dropped (journal-row-unusable-annotations.ts).
// Older rewind replaces unknown turn/tool/resolution states with placeholders and blocks with raw-JSON text, retaining unknown bodies.
// History pages lack row v: extensions must also remain safe for older clients.

import * as compactionSchemas from '../conversation-context/agent-session-compaction'
import { BOT_JOURNAL_ITEM_BODIES } from './agent-session-journal-bot-item-schemas'
import { BoundedPayload, ProviderFrame } from './agent-session-journal-bounded-payload-schema'
import * as z from 'zod'
import { AgentSessionContextUsageSchema } from '../conversation-context/agent-session-context-usage-schema'
import { AgentJournalThreadGoalStateSchema } from './agent-session-journal-thread-goal-schema'
import { AgentSessionFailureFactSchema } from '../failures/agent-session-failure-fact-schema'
import { openDiscriminatedUnion } from './agent-session-journal-open-union'
import { CodexSpawn, SubagentEntry } from './agent-session-journal-subagent-schema'
import * as StatusRowSchemas from './agent-session-status-row-schemas'
import {
  AgentJournalApprovalMatchedAskRuleSchema as ApprovalMatchedAskRule,
  AgentJournalApprovalSubjectSchema
} from './agent-session-journal-approval-subject-schema'
import {
  AGENT_JOURNAL_PROMPT_INTENTS,
  type AgentJournalItemBody,
  type AgentJournalMessageItem,
  type AgentJournalRenderItem
} from './agent-session-journal-types'
import { AgentJournalResolutionSchema } from './agent-session-journal-resolution-schema'
import { lazyZodSchema, unwrapLazyZodSchema } from '../../schema/lazy-zod-schema'
import { FreeTextInput } from './agent-session-journal-free-text-input-schema'
import { BlockMcpApp, JournalMcpApp } from './agent-session-journal-mcp-app-schema'
import { EditPatch, toolMetadataFields } from './agent-session-journal-tool-metadata-schema'

/** Provider IDs are opaque; reject all-whitespace values without rewriting valid IDs. */
const ProviderCallId = lazyZodSchema(() =>
  z
    .string()
    .refine((value) => value.trim().length > 0, 'callId must contain a non-whitespace character')
)

/** Skip unknown block types, but reject malformed payloads of known types. */
const Block = lazyZodSchema(() =>
  openDiscriminatedUnion(
    z.discriminatedUnion('type', [
      z.object({
        type: z.literal('text'),
        text: z.string(),
        presentation: z.string().optional(),
        tone: z.string().optional(),
        providerFrame: ProviderFrame.optional()
      }),
      // JSON.stringify drops input: undefined, so persisted canonical calls may omit it.
      z.object({
        type: z.literal('tool-call'),
        name: z.string(),
        input: z.unknown().optional(),
        callId: ProviderCallId.optional(),
        ...toolMetadataFields(),
        mcpApp: BlockMcpApp.optional()
      }),
      z.object({
        type: z.literal('tool-result'),
        output: z.string(),
        incompletePrEvidence: z.literal(true).optional(),
        isError: z.boolean().optional()
      }),
      z.object({
        type: z.literal('image-ref'),
        path: z.string().optional(),
        url: z.string().optional(),
        alt: z.string().optional()
      }),
      z.object({
        type: z.literal('subagent-group'),
        groupId: z.string(),
        agents: z.array(SubagentEntry)
      }),
      // `outcomeBasis` and `background` stay open for the same reason `state` does.
      SubagentEntry.extend({
        type: z.literal('subagent'),
        groupId: z.string(),
        parentId: z.string().optional(),
        run: z.string().optional(),
        outcomeBasis: z.string().optional(),
        background: z.boolean().optional()
      }),
      // Keep kind/state open for newer vocabularies; renderers fall back on unknown values.
      z.object({
        type: z.literal('background-task'),
        taskId: z.string().min(1),
        kind: z.string().min(1),
        label: z.string(),
        state: z.string().min(1),
        parentToolUseId: z.string().optional(),
        summary: z.string().optional(),
        error: z.string().optional(),
        outputFile: z.string().optional(),
        tokens: z.number().optional(),
        usageLimitedAgents: z.number().optional(),
        usageLimitTurnItemId: z.string().optional(),
        startedAt: z.number().optional(),
        settledAt: z.number().optional()
      })
    ])
  )
)

const PromptOption = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    label: z.string(),
    description: z.string().optional(),
    preview: z.string().optional(),
    intent: z.enum(AGENT_JOURNAL_PROMPT_INTENTS).optional(),
    sessionOnly: z.literal(true).optional()
  })
)

const Question = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    question: z.string(),
    header: z.string().optional(),
    multiSelect: z.boolean(),
    options: z.array(PromptOption),
    freeTextQuestionId: z.string().optional(),
    freeTextInput: FreeTextInput.optional(),
    skippable: z.literal(true).optional()
  })
)

const MessageBody = lazyZodSchema(() =>
  z.object({
    kind: z.literal('message'),
    role: z.string().min(1),
    blocks: z.array(Block),
    // Open like roles: a send mode a newer build writes must not turn the row malformed.
    sentAs: z.string().min(1).optional(),
    command: compactionSchemas.AgentJournalMessageCommandSchema.optional(),
    skills: z.array(z.object({ name: z.string().min(1), path: z.string().min(1) })).optional(),
    // Open like `sentAs`: a state a newer host writes reads as completed, never malformed.
    state: z.string().min(1).optional(),
    completedAt: z.number().finite().optional()
  })
)
const MessageMetadata = lazyZodSchema(() => MessageBody.omit({ blocks: true }))

/** A turn's lifecycle, as the turn item and the legacy status row both carry it. */
const createTurnLifecycleFields = () => ({
  turnId: z.string(),
  state: z.string().min(1),
  // Keep newer verdicts readable; readAgentJournalTurnOutcome maps unplaceable ones to unknown.
  outcome: z.string().min(1).optional(),
  userItemId: z.string().min(1).optional(),
  startedAt: z.number().finite().positive().optional(),
  requestedAt: z.number().finite().positive().optional(),
  completedAt: z.number().finite().positive().optional(),
  durationMs: z.number().finite().nonnegative().optional()
})

const KnownItemBody = lazyZodSchema(() => {
  const resolution = unwrapLazyZodSchema(AgentJournalResolutionSchema)
  const turnLifecycleFields = createTurnLifecycleFields()
  return z.discriminatedUnion('kind', [
    MessageBody,
    z.object({
      kind: z.literal('agent-start'),
      dispatchId: z.string().min(1),
      task: z.string(),
      agent: z.string().min(1).optional()
    }),
    z.object({
      kind: z.literal('agent-handoff'),
      launchId: z.string().min(1),
      task: z.string()
    }),
    z.object({
      kind: z.literal('tool-call'),
      ...toolMetadataFields(),
      name: z.string(),
      // See the tool-call block: the key itself is lost when `input` is undefined.
      input: z.unknown().optional(),
      callId: ProviderCallId.optional(),
      codexHelperTurnId: z.string().nullish(),
      codexHelperPreview: z.literal(true).optional(),
      codexHelperSnapshot: z.literal(true).optional(),
      dshPrecedingCalls: z.number().int().nonnegative().optional(),
      state: z.string().min(1),
      // Open like `state`: an ending a newer build writes reads as the `state` beside it.
      endedAs: z.string().min(1).optional(),
      // Additive annotation: the host time a live revision ended the call, while observedAt keeps its start.
      completedAt: z.number().finite().optional(),
      output: BoundedPayload.optional(),
      incompletePrEvidence: z.literal(true).optional(),
      verifiedPushEdges: z.literal(true).optional(),
      mcpApp: JournalMcpApp.optional(),
      editPatch: EditPatch.optional()
    }),
    z.object({
      kind: z.literal('diff'),
      path: z.string(),
      paths: z.array(z.string()).optional(),
      patch: BoundedPayload
    }),
    z.object({
      kind: z.literal('approval'),
      title: z.string(),
      displayName: z.string().optional(),
      toolName: z.string().optional(),
      description: z.string().optional(),
      decisionReason: z.string().optional(),
      blockedPath: z.string().optional(),
      matchedAskRule: ApprovalMatchedAskRule.optional(),
      subject: AgentJournalApprovalSubjectSchema.optional(),
      personOnly: z.literal(true).optional(),
      declineFeedback: z.literal(true).optional(),
      withoutCommand: z.literal(true).optional(),
      detail: z.string().nullable(),
      options: z.array(PromptOption),
      resolution
    }),
    z.object({
      kind: z.literal('question'),
      question: z.string(),
      options: z.array(PromptOption),
      questions: z.array(Question).optional(),
      freeTextQuestionId: z.string().optional(),
      freeTextInput: FreeTextInput.optional(),
      resolution
    }),
    z.object({
      kind: z.literal('status'),
      text: z.string(),
      presentation: z.string().optional(),
      contextClear: z
        .object({
          operationId: z.string().min(1).max(512),
          afterFence: z.number().int().nonnegative(),
          clearedAt: z.number().int().nonnegative()
        })
        .optional(),
      tone: z.string().optional(),
      turnLifecycle: z.object(turnLifecycleFields).optional(),
      providerFrame: ProviderFrame.optional(),
      threadGoal: AgentJournalThreadGoalStateSchema.optional(),
      goalStopRecovery: z
        .object({
          id: z.string().uuid(),
          fence: z.number().int().positive(),
          evidence: z
            .object({
              goalId: z.string().min(1).max(256),
              hostStamp: z.string().regex(/^[0-9a-f]{64}$/)
            })
            .optional()
        })
        .optional(),
      failure: AgentSessionFailureFactSchema.optional(),
      orcaStop: z.object({ cause: z.string().min(1) }).optional(),
      forkedFrom: z
        .object({
          sessionId: z.string().min(1),
          sourceForked: z.literal(true).optional(),
          sourceMissing: z.literal(true).optional(),
          sourceKeepsSchedules: z.literal(true).optional()
        })
        .optional(),
      harnessSwitch: StatusRowSchemas.AgentJournalHarnessSwitchSchema.optional(),
      compaction: StatusRowSchemas.AgentJournalCompactionTokensSchema.optional(),
      liveRetryShown: z.literal(true).optional(),
      ciResultAt: z.number().int().nonnegative().optional()
    }),
    z.object({
      kind: z.literal('turn'),
      ...turnLifecycleFields,
      steered: z.literal(true).optional(),
      endInferred: z.literal(true).optional(),
      contextUsage: AgentSessionContextUsageSchema.optional(),
      providerTurnId: z.string().min(1).optional(),
      codexSpawnedHelpers: z.array(CodexSpawn).optional(),
      originTurnItemId: z.string().min(1).optional(),
      originCallIds: z.array(z.string().min(1)).optional(),
      answeredTurnItemIds: z.array(z.string().min(1)).optional()
    }),
    ...BOT_JOURNAL_ITEM_BODIES
  ])
})

const AGENT_JOURNAL_ITEM_BODY_KIND_LIST = [
  'message',
  'agent-start',
  'agent-handoff',
  'tool-call',
  'diff',
  'approval',
  'question',
  'status',
  'turn',
  'automation-saved',
  'tool-added',
  'wait-ended',
  'automation-run-not-started',
  'bot-item-note'
] as const

/** Every body kind this build knows; a body of another kind is kept as-is and drawn by nobody. */
export const AGENT_JOURNAL_ITEM_BODY_KINDS: ReadonlySet<string> = new Set(
  AGENT_JOURNAL_ITEM_BODY_KIND_LIST
)
export const AgentJournalItemBodySchema = lazyZodSchema(() => openDiscriminatedUnion(KnownItemBody))

/** Keep producerKind open so newer producer types remain readable across the wire. */
export function agentJournalProducerLinkageFields() {
  return {
    // Empty IDs count as present and would permanently hide a parent's own row from parent-scoped readers.
    agentId: z.string().min(1).optional(),
    parentAgentId: z.string().min(1).optional(),
    providerParentRef: z.string().min(1).optional(),
    producerKind: z.string().min(1).optional(),
    attempt: z.number().int().optional()
  } as const
}

/** Preserve unknown scope kinds from newer hosts without claiming a turn boundary or rejecting their content. */
export const AgentJournalTurnScopeSchema = lazyZodSchema(() =>
  z.object({
    kind: z.string().min(1),
    turnItemId: z.string().min(1).optional()
  })
)

export const AgentJournalRenderItemSchema = lazyZodSchema(() =>
  z.object({
    itemId: z.string().min(1),
    revision: z.number().int(),
    body: AgentJournalItemBodySchema,
    sequence: z.number().int(),
    sequenceIndex: z.number().int().nonnegative().optional(),
    observedAt: z.number(),
    recovered: z.literal(true).optional(),
    recoveredAt: z.number().optional(),
    turnScope: AgentJournalTurnScopeSchema.optional(),
    shortened: z.literal(true).optional(),
    ...agentJournalProducerLinkageFields()
  })
)

export function isAdmissibleAgentJournalItemBody(value: unknown): value is AgentJournalItemBody {
  return AgentJournalItemBodySchema.safeParse(value).success
}

/** The wire's known arms, in order; saved-outcome storage declares them in full
 *  (journal-storage-schema.ts). */
export const AgentJournalKnownSchemas = {
  get blocks() {
    return Block.options[0].options
  },
  get bodies() {
    return KnownItemBody.options
  },
  get resolution() {
    return unwrapLazyZodSchema(AgentJournalResolutionSchema)
  }
}

/** Submission rows may only carry a user-authored message body. */
export function isAdmissibleAgentJournalMessageBody(
  value: unknown
): value is AgentJournalMessageItem {
  return MessageBody.safeParse(value).success
}

/** Plain text snapshots validate their unchanged block shape before entering the narrow writer. */
export function isAdmissibleAgentJournalMessageMetadata(value: unknown): boolean {
  return MessageMetadata.safeParse(value).success
}

export function isAdmissibleAgentJournalRenderItem(
  value: unknown
): value is AgentJournalRenderItem {
  return AgentJournalRenderItemSchema.safeParse(value).success
}

/** Prove canonical writes are admissible on replay; open-string schemas are deliberately wider, so the converse need not hold. */
type Admits<T extends true> = T
type KnownItemBodyKind = z.output<typeof KnownItemBody>['kind']
type ListedItemBodyKind = (typeof AGENT_JOURNAL_ITEM_BODY_KIND_LIST)[number]
export type CanonicalJournalTypesAreAdmissible = [
  Admits<AgentJournalItemBody extends z.input<typeof AgentJournalItemBodySchema> ? true : false>,
  Admits<AgentJournalMessageItem extends z.input<typeof MessageBody> ? true : false>,
  Admits<
    AgentJournalRenderItem extends z.input<typeof AgentJournalRenderItemSchema> ? true : false
  >,
  Admits<Exclude<KnownItemBodyKind, ListedItemBodyKind> extends never ? true : false>,
  Admits<Exclude<ListedItemBodyKind, KnownItemBodyKind> extends never ? true : false>
]
