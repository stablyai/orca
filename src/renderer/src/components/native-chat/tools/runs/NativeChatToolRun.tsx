import { use, useContext, useMemo, useState } from 'react'
import { NativeChatExpandable } from '../../messages/disclosure/NativeChatExpandable'
import { useNativeChatDisclosure } from '../../messages/disclosure/native-chat-disclosure-store'
import { NativeChatTranscriptScrollContext } from '../../viewport/scroll/native-chat-transcript-scroll-context'
import { Check } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import {
  isToolCallBlock,
  type NativeChatBackgroundTaskBlock,
  type NativeChatBlock,
  type NativeChatSubagentGroupBlock,
  type NativeChatToolCallBlock
} from '../../../../../../shared/native-chat/native-chat-types'
import { isRenderableSubagentGroup } from '../../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import type { NativeChatDiffReveal } from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import {
  NATIVE_CHAT_LIVE_STEP_WORDS,
  nativeChatToolRunSentence
} from './native-chat-tool-run-label'
import {
  createNativeChatLiveStepLabeler,
  nativeChatLiveStepFacts
} from '../../../../../../shared/native-chat/tools/native-chat-live-step'
import { NativeChatLiveStepText } from '../../conversation/turns/NativeChatLiveStepClock'
import { NativeChatRunThinkingContext } from '../../conversation/slots/use-native-chat-shown-live-line'
import { useNativeChatRunThinkingFit } from './use-native-chat-run-thinking-fit'
import { NATIVE_CHAT_TOOL_ACTIVITY_COPY } from '../../../../../../shared/native-chat/tools/native-chat-tool-activity'
import { nativeChatToolRunHeader } from '../../../../../../shared/native-chat/tools/native-chat-tool-run-header'
import { nativeChatToolRunIconName } from '../../../../../../shared/native-chat/tools/native-chat-tool-icon'
import { nativeChatAskRunSubject } from '../../../../../../shared/native-chat/input/questions/native-chat-ask-row'
import { NativeChatAwaitingInputRow } from '../../prompts/NativeChatAwaitingInputRow'
import { NativeChatBackgroundTaskRun } from '../tasks/NativeChatBackgroundTaskRun'
import { NativeChatSubagentRun } from '../../subagents/NativeChatSubagentRun'
import { NativeChatToolRunIcon } from '../lines/NativeChatToolIcon'
import { NativeChatToolRunCallCounts } from './NativeChatToolRunCallCounts'
import { NativeChatToolRunMemberList } from './NativeChatToolRunMemberList'
import { NativeChatBrowserRunPageButton } from './NativeChatBrowserPageButton'
import { NativeChatImageAttachments } from '../../media/images/NativeChatImageAttachments'
import { NativeChatMcpApps } from '../../mcp-apps/NativeChatMcpApps'
import { nativeChatToolRunViewedImages } from '../../../../../../shared/native-chat/tools/native-chat-tool-viewed-images'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'

/** Insert keyed asides before their block or after the final block. */
export type NativeChatToolRunAsides = {
  before: ReadonlyMap<NativeChatBlock, readonly React.JSX.Element[]>
  after: readonly React.JSX.Element[]
}

/** Work rows of one kind sit the transcript's small gap apart. */
const WORK_ROWS_CLASS = 'flex flex-col gap-2'

/** Stable empty default: a fresh array literal per render breaks memoization. */
const NO_SUBAGENT_GROUPS: NativeChatSubagentGroupBlock[] = []
const NO_BACKGROUND_TASKS: NativeChatBackgroundTaskBlock[] = []

export function NativeChatToolRun({
  blocks,
  previousTodoWrite,
  previousUpdatePlan,
  revealedDiff,
  onRevealDiff,
  subagentGroups = NO_SUBAGENT_GROUPS,
  onOpenSubagent,
  backgroundTasks = NO_BACKGROUND_TASKS,
  followsProse = true,
  expandSignal,
  activeTurnIsWorking,
  trailing,
  disclosureId,
  asides,
  runtimeContext
}: {
  blocks: NativeChatBlock[]
  previousTodoWrite?: NativeChatToolCallBlock
  previousUpdatePlan?: NativeChatToolCallBlock
  revealedDiff?: NativeChatDiffReveal
  onRevealDiff?: (element: HTMLElement) => void
  /** Spawn-group rosters that belong with this run's activity, one row each. */
  subagentGroups?: NativeChatSubagentGroupBlock[]
  /** Opens one of the rosters' subagents in its own view. */
  onOpenSubagent?: (agentId: string) => void
  /** Background tasks that belong with this run's activity, one row each. */
  backgroundTasks?: NativeChatBackgroundTaskBlock[]
  /** The row draws prose above this run, which the run then sits just under. */
  followsProse?: boolean
  /** Legacy view-level default; production native-chat entry points pass false. */
  expandSignal: boolean
  /** Structured lifecycle state, when available, keeps orphaned running calls from spinning. */
  activeTurnIsWorking?: boolean
  /** Only a working turn’s trailing run stays live; omitted means trailing for compatibility. */
  trailing?: boolean
  /** Remember disclosure by message id outside the windowed row’s lifetime. */
  disclosureId?: string
  asides?: NativeChatToolRunAsides
  runtimeContext?: RuntimeFileOperationArgs | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const spacing = followsProse ? 'mt-2' : undefined
  // Key reader overrides by controlling disclosure state so returning restores them without mid-render store writes.
  const runKey =
    disclosureId === undefined
      ? undefined
      : `run:${disclosureId}:${expandSignal}:${revealedDiff?.requestId ?? '-'}`
  const { open, setOpen } = useNativeChatDisclosure(runKey, revealedDiff ? true : expandSignal)
  const transcriptScroll = useContext(NativeChatTranscriptScrollContext)

  // Share the renderability predicate with slot selection so childless groups cannot create empty margin wrappers.
  const subagentRows = subagentGroups
    .filter(isRenderableSubagentGroup)
    .map((group) => (
      <NativeChatSubagentRun
        key={group.groupId}
        block={group}
        disclosureId={disclosureId}
        onOpenSubagent={onOpenSubagent}
      />
    ))
  // Roster/task rows bypass tool-header hiding because they carry durable state beyond the originating turn.
  const standaloneRows = [
    ...subagentRows,
    ...backgroundTasks.map((task) => <NativeChatBackgroundTaskRun key={task.taskId} block={task} />)
  ]
  const {
    asks,
    work: headerBlocks,
    askIsActive,
    live,
    callCount,
    fallbackLabel: fallbackKey,
    latestCallLabel,
    iconName: settledHeaderIcon,
    succeeded: runSucceeded,
    failedCallCount,
    interruptedCallCount,
    step,
    gap
  } = useMemo(
    () => nativeChatToolRunHeader(blocks, { activeTurnIsWorking, trailing, skipLatestLabel: true }),
    [activeTurnIsWorking, blocks, trailing]
  )
  // Open, the running member rows name their own step, so the header keeps the run sentence.
  const stepFacts = useMemo(
    () => (step && !open ? nativeChatLiveStepFacts(step) : null),
    [step, open]
  )
  const liveCalls = useMemo(
    () => (step && open ? new Set<NativeChatBlock>(step.calls) : undefined),
    [step, open]
  )
  // The running step shows its own kind's icon; the whole run's icon returns once it settles.
  const headerIcon = useMemo(
    () => (stepFacts && step ? nativeChatToolRunIconName(step.calls) : settledHeaderIcon),
    [stepFacts, step, settledHeaderIcon]
  )
  const [stepLabeler] = useState(createNativeChatLiveStepLabeler)
  const stepLabel = stepFacts ? stepLabeler(stepFacts, NATIVE_CHAT_LIVE_STEP_WORDS, t) : null
  // Between calls the run reads settled; once the turn goes quiet its header says it is thinking.
  // Only a run between calls reads the context, so its edges re-render that header alone.
  const thinking = gap && use(NativeChatRunThinkingContext)
  const pulses = live && !gap
  // A running member row carries the live signal, so the header above it stays still.
  const headerPulses = pulses && step === undefined
  const viewedImages = useMemo(() => nativeChatToolRunViewedImages(headerBlocks), [headerBlocks])
  const hasAskCall = asks.length > 0
  const askSubject = hasAskCall ? nativeChatAskRunSubject(asks) : null
  const showsHeader = !hasAskCall || callCount > 0
  // A single command is more recognizable than its category summary. Its words read translate(), so key it on `t`.
  const runSentence =
    stepFacts === null
      ? recomputeOn([t], () => nativeChatToolRunSentence(headerBlocks, { live: pulses }))
      : null
  const fallbackLabel =
    fallbackKey === 'result'
      ? t('components.native-chat.tool.result', NATIVE_CHAT_TOOL_ACTIVITY_COPY.result)
      : t('components.native-chat.tool.callCount', '{{count}} tool calls', {
          count: callCount,
          defaultValue_one: '{{count}} tool call'
        })
  const headerLabel = stepLabel ?? runSentence ?? fallbackLabel
  const thinkingFit = useNativeChatRunThinkingFit(thinking, headerLabel)
  const thinkingShows = thinking && thinkingFit.oneLine !== null

  // The marks belong to the settled sentence, so " · Thinking" follows them.
  const settledMarks =
    failedCallCount > 0 || interruptedCallCount > 0 || (!pulses && runSucceeded) ? (
      <>
        <NativeChatToolRunCallCounts failed={failedCallCount} interrupted={interruptedCallCount} />
        {/* Mark stated success once calls settle, between calls too; a pulsing legacy run is not complete. */}
        {!pulses && runSucceeded ? (
          <span className="flex h-[1lh] shrink-0 items-center self-start">
            <Check aria-hidden className="size-3 shrink-0 text-chat-foreground-faint" />
          </span>
        ) : null}
      </>
    ) : null

  // Standalone rosters/tasks have no tool calls for a header to summarize.
  if (blocks.length === 0) {
    return standaloneRows.length > 0 ? (
      <div className={cn(spacing, WORK_ROWS_CLASS)}>{standaloneRows}</div>
    ) : null
  }

  return (
    <div className={spacing}>
      {standaloneRows.length > 0 ? (
        <div className={cn(WORK_ROWS_CLASS, 'mb-2')}>{standaloneRows}</div>
      ) : null}
      {hasAskCall ? (
        <NativeChatAwaitingInputRow
          subject={askSubject}
          pending={askIsActive}
          disclosureKey={disclosureId === undefined ? undefined : `ask:${disclosureId}`}
          // A grouped ask here still names only its count.
          listsQuestions={false}
        />
      ) : null}
      {!showsHeader ? null : (
        <div className="flex items-start gap-1">
          {/* Keep one header across live/settled states; summary line-height aligns marks and wrapped text. */}
          <button
            type="button"
            onClick={() => {
              if (!open && !live) {
                transcriptScroll?.readerLeavesEnd()
              }
              setOpen(!open)
            }}
            className="group/tool-run flex min-h-6 min-w-0 flex-1 items-baseline gap-1.5 rounded-md py-0.5 text-left text-sm leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            aria-expanded={open}
            title={stepFacts?.title ?? undefined}
            data-native-chat-tool-run-state={pulses ? 'live' : 'settled'}
          >
            {headerIcon ? (
              <span className="flex h-[1lh] shrink-0 items-center self-start">
                <NativeChatToolRunIcon
                  iconName={headerIcon}
                  className="text-chat-foreground-faint"
                />
              </span>
            ) : null}
            {/* Keep the collapsed header bounded; the tool detail carries the full command. */}
            <NativeChatLiveStepText
              label={headerLabel}
              startedAt={stepFacts?.startedAt ?? null}
              clock={stepFacts?.startedAt != null}
              shimmer={stepFacts !== null}
              joiner="dot"
              detail={
                thinkingShows ? t('components.native-chat.status.thinking', 'Thinking') : undefined
              }
              mark={thinkingShows ? settledMarks : null}
              shownLabel={thinkingFit.shownLabel}
              labelRef={thinkingFit.labelRef}
              rowRef={thinkingFit.rowRef}
              fillRow={thinkingShows}
              className={
                stepFacts
                  ? 'truncate text-chat-foreground'
                  : cn(
                      'text-sm leading-relaxed transition-colors',
                      thinkingShows && thinkingFit.oneLine
                        ? 'truncate'
                        : 'line-clamp-2 whitespace-normal break-words',
                      headerPulses
                        ? 'max-w-[72%] shrink-0 animate-pulse text-chat-foreground motion-reduce:animate-none'
                        : 'text-chat-foreground-faint group-hover/tool-run:text-chat-foreground'
                    )
              }
            />
            {thinkingShows ? null : settledMarks}
            {latestCallLabel ? (
              <span className="min-w-0 truncate font-sans text-xs text-chat-foreground-faint">
                {latestCallLabel}
              </span>
            ) : null}
          </button>
          <NativeChatBrowserRunPageButton calls={headerBlocks.filter(isToolCallBlock)} />
        </div>
      )}
      {/* A read's result is the image the agent saw, so it shows without opening the run. */}
      <NativeChatImageAttachments
        blocks={viewedImages}
        runtimeContext={runtimeContext}
        className="mb-0 mt-1"
      />
      <NativeChatMcpApps blocks={headerBlocks} />
      <NativeChatExpandable open={open && showsHeader}>
        <NativeChatToolRunMemberList
          blocks={blocks}
          headerBlocks={headerBlocks}
          asides={asides}
          previousTodoWrite={previousTodoWrite}
          previousUpdatePlan={previousUpdatePlan}
          revealedDiff={revealedDiff}
          onRevealDiff={onRevealDiff}
          disclosureId={disclosureId}
          liveCalls={liveCalls}
        />
      </NativeChatExpandable>
    </div>
  )
}
