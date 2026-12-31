import { use, useContext, useMemo, useState } from 'react'
import { NativeChatExpandable } from '../../messages/disclosure/NativeChatExpandable'
import { nativeChatToolRunDisclosureKey } from '../../messages/disclosure/native-chat-disclosure-keys'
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
import { nativeChatRunCallWords, nativeChatToolRunSentence } from './native-chat-tool-run-label'
import {
  NativeChatLiveClock,
  NativeChatLiveStepContext,
  NativeChatLiveSweep,
  NativeChatRunClock,
  useNativeChatPauseInRun
} from '../../conversation/turns/NativeChatLiveClock'
import { NATIVE_CHAT_TOOL_ACTIVITY_COPY } from '../../../../../../shared/native-chat/tools/native-chat-tool-activity'
import { truncateToolDetail } from '../../../../../../shared/native-chat/tools/native-chat-tool-summary'
import { nativeChatLoneRunCommand } from '../../../../../../shared/native-chat/tools/native-chat-tool-run-sentence'
import { nativeChatToolLineLabel } from '../../../../../../shared/native-chat/tools/native-chat-tool-line-label'
import { nativeChatToolRunHeader } from '../../../../../../shared/native-chat/tools/native-chat-tool-run-header'
import { nativeChatAskRunSubject } from '../../../../../../shared/native-chat/input/questions/native-chat-ask-row'
import { NativeChatAwaitingInputRow } from '../../prompts/NativeChatAwaitingInputRow'
import { NativeChatBackgroundTaskRun } from '../tasks/NativeChatBackgroundTaskRun'
import { NativeChatSubagentRun } from '../../subagents/NativeChatSubagentRun'
import { useNativeChatCommandFind } from '../../viewport/find/use-native-chat-command-find'
import { NativeChatToolRunIcon } from '../lines/NativeChatToolIcon'
import { describeLatestToolCall } from '#shared/native-chat/tools/native-chat-tool-activity'
import { useNativeChatShownCall } from './use-native-chat-shown-call'
import { NativeChatToolRunCallCounts } from './NativeChatToolRunCallCounts'
import { NativeChatToolRunMemberList } from './NativeChatToolRunMemberList'
import { NativeChatBrowserRunPageButton } from './NativeChatBrowserPageButton'
import { NativeChatImageAttachments } from '../../media/images/NativeChatImageAttachments'
import { NativeChatMcpAppToggles } from '../../mcp-apps/NativeChatMcpAppToggles'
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
  // A run that opens on a thought has only that folded thought above its first call.
  const spacing = followsProse && !asides?.before.has(blocks[0]!) ? 'mt-2' : undefined
  // Key reader overrides by controlling disclosure state so returning restores them without mid-render store writes.
  const runKey =
    disclosureId === undefined
      ? undefined
      : nativeChatToolRunDisclosureKey(disclosureId, expandSignal, revealedDiff?.requestId)
  const { open, setOpen, deferToolRunMount } = useNativeChatDisclosure(
    runKey,
    revealedDiff ? true : expandSignal
  )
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
  const header = useMemo(
    () => nativeChatToolRunHeader(blocks, { activeTurnIsWorking, trailing }),
    [activeTurnIsWorking, blocks, trailing]
  )
  const step = header.live ? use(NativeChatLiveStepContext) : undefined
  const {
    asks,
    work: headerBlocks,
    askIsActive,
    live,
    callCount,
    fallbackLabel: fallbackKey,
    iconName: settledHeaderIcon,
    succeeded: runSucceeded,
    failedCallCount,
    interruptedCallCount
  } = header
  // A lone command names itself instead of its count, running or finished.
  const loneCommand = useMemo(() => nativeChatLoneRunCommand(headerBlocks), [headerBlocks])
  // One reading of the live turn finds its running call; a run without that call has none.
  const liveCall = step?.call
  const runningCall = liveCall && headerBlocks.includes(liveCall) ? liveCall : undefined
  const running = runningCall !== undefined
  // A live run's line names a call and nothing else, opened or not: its count, tense and pauses would
  // each move or swap it.
  const shownCall = useNativeChatShownCall(headerBlocks, live)
  const named = shownCall && describeLatestToolCall(shownCall.call)
  const [clickedCall, setClickedCall] = useState<NativeChatToolCallBlock>()
  const pause =
    step?.pause && shownCall && !shownCall.running && headerBlocks.includes(step.pause.call)
      ? step.pause
      : undefined
  // Opened, the pause's thoughts can be read, on the line below.
  const thoughtsBelow = open && pause?.thoughtId !== undefined
  useNativeChatPauseInRun(named === undefined ? null : open ? 'opened' : 'collapsed')
  const { ownWords, callLabel, callCommand, clock } = recomputeOn([t], () =>
    nativeChatRunCallWords(header, loneCommand, runningCall, t)
  )
  const rowWords = named ? named.label : (ownWords ?? callLabel)
  // An opened read, search or list line leaves its command out, so Find still needs it in the header.
  const openLineHasCommand = useMemo(() => {
    if (!open || !loneCommand) {
      return false
    }
    const { fullCommand, commandDetail, target } = nativeChatToolLineLabel(loneCommand.call)
    return fullCommand !== null || commandDetail !== null || target === loneCommand.command
  }, [loneCommand, open])
  const undrawnCommand = named
    ? named.command
    : (loneCommand?.command ?? (open ? null : callCommand))
  const found = useNativeChatCommandFind(rowWords, openLineHasCommand ? rowWords : undrawnCommand)
  const viewedImages = useMemo(() => nativeChatToolRunViewedImages(headerBlocks), [headerBlocks])
  const hasAskCall = asks.length > 0
  const askSubject = hasAskCall ? nativeChatAskRunSubject(asks) : null
  const showsHeader = !hasAskCall || callCount > 0
  // Its words read translate(), so key it on `t`.
  const runSentence = recomputeOn([t], () =>
    nativeChatToolRunSentence(headerBlocks, { live: running })
  )
  const fallbackLabel =
    fallbackKey === 'result'
      ? t('components.native-chat.tool.result', NATIVE_CHAT_TOOL_ACTIVITY_COPY.result)
      : t('components.native-chat.tool.callCount', '{{count}} tool calls', {
          count: callCount,
          defaultValue_one: '{{count}} tool call'
        })

  const headerWords = (ownWords && found) || ownWords || (runSentence ?? fallbackLabel)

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
              setClickedCall(open ? undefined : shownCall?.call)
              setOpen(!open)
            }}
            className="group/tool-run flex min-h-6 min-w-0 flex-1 items-baseline gap-1.5 rounded-md py-0.5 text-left text-sm leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            aria-expanded={open}
            // Hover text, which screen readers read after the row's words.
            title={loneCommand ? truncateToolDetail(loneCommand.command) : undefined}
            aria-live="polite"
            data-native-chat-tool-run-state={live ? 'live' : 'settled'}
          >
            {settledHeaderIcon ? (
              <span className="flex h-[1lh] shrink-0 items-center self-start">
                <NativeChatToolRunIcon
                  iconName={settledHeaderIcon}
                  className="text-chat-foreground-faint"
                />
              </span>
            ) : null}
            {named ? (
              <>
                <span
                  className={cn(
                    'relative min-w-0 text-sm leading-relaxed text-muted-foreground',
                    found === null ? 'truncate' : 'break-words'
                  )}
                >
                  {found ?? named.label}
                  <NativeChatLiveSweep words={named.label} />
                </span>
                <NativeChatToolRunCallCounts
                  failed={failedCallCount}
                  interrupted={interruptedCallCount}
                />
                <NativeChatRunClock
                  callStartedAt={
                    shownCall.running && liveCall === shownCall.call
                      ? (step?.startedAt ?? null)
                      : null
                  }
                  pause={thoughtsBelow ? undefined : pause}
                />
              </>
            ) : (
              <>
                {/* Keep the collapsed header bounded; the tool detail carries the full command. */}
                <span
                  dir={ownWords ? 'auto' : undefined}
                  className={cn(
                    'min-w-0 text-sm leading-relaxed transition-colors',
                    (ownWords ? found === null : live)
                      ? 'truncate'
                      : 'whitespace-normal break-words',
                    !ownWords && !live && 'line-clamp-2',
                    // Leaves the call, failure count and clock their room; the count gives way first.
                    live && callLabel !== null && 'max-w-[max(3rem,100%-10rem)] shrink-0',
                    running
                      ? 'relative text-muted-foreground'
                      : 'text-chat-foreground-faint group-hover/tool-run:text-chat-foreground'
                  )}
                >
                  {headerWords}
                  {running ? <NativeChatLiveSweep words={headerWords} /> : null}
                </span>
                <NativeChatToolRunCallCounts
                  failed={failedCallCount}
                  interrupted={interruptedCallCount}
                />
                {/* Mark only stated success after settlement; idle gaps between live calls are not completion. */}
                {!live && runSucceeded ? (
                  <span className="flex h-[1lh] shrink-0 items-center self-start">
                    <Check aria-hidden className="size-3 shrink-0 text-chat-foreground-faint" />
                  </span>
                ) : null}
                {callLabel ? (
                  <span
                    className={cn(
                      'min-w-0 font-sans text-sm text-chat-foreground-faint',
                      found === null ? 'truncate' : 'break-words'
                    )}
                  >
                    {found ?? callLabel}
                  </span>
                ) : null}
                {clock ? <NativeChatLiveClock /> : null}
              </>
            )}
          </button>
          <NativeChatBrowserRunPageButton calls={headerBlocks.filter(isToolCallBlock)} />
          <NativeChatMcpAppToggles blocks={headerBlocks} />
        </div>
      )}
      {/* A read's result is the image the agent saw, so it shows without opening the run. */}
      <NativeChatImageAttachments
        blocks={viewedImages}
        runtimeContext={runtimeContext}
        className="mb-0 mt-1"
      />
      <NativeChatMcpApps blocks={headerBlocks} />
      <NativeChatExpandable deferMount={deferToolRunMount} open={open && showsHeader}>
        <NativeChatToolRunMemberList
          blocks={blocks}
          headerBlocks={headerBlocks}
          openedCommand={clickedCall ?? loneCommand?.call}
          asides={asides}
          previousTodoWrite={previousTodoWrite}
          previousUpdatePlan={previousUpdatePlan}
          revealedDiff={revealedDiff}
          onRevealDiff={onRevealDiff}
          disclosureId={disclosureId}
        />
      </NativeChatExpandable>
    </div>
  )
}
