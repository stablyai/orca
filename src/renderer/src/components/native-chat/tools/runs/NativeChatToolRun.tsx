import { Fragment, useContext, useMemo } from 'react'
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
import { nativeChatToolRunSentence } from './native-chat-tool-run-label'
import { NATIVE_CHAT_TOOL_ACTIVITY_COPY } from '../../../../../../shared/native-chat/tools/native-chat-tool-activity'
import { truncateToolDetail } from '../../../../../../shared/native-chat/tools/native-chat-tool-summary'
import { nativeChatLoneRunCommand } from '../../../../../../shared/native-chat/tools/native-chat-tool-run-sentence'
import { nativeChatToolLineLabel } from '../../../../../../shared/native-chat/tools/native-chat-tool-line-label'
import { NativeChatCodemodeCard } from '../codemode/NativeChatCodemodeCard'
import { asidesForBlocks, partitionCodemodeRun } from './native-chat-codemode-run'
import { nativeChatToolRunHeader } from '../../../../../../shared/native-chat/tools/native-chat-tool-run-header'
import { nativeChatAskRunSubject } from '../../../../../../shared/native-chat/input/questions/native-chat-ask-row'
import { NativeChatAwaitingInputRow } from '../../prompts/NativeChatAwaitingInputRow'
import { NativeChatBackgroundTaskRun } from '../tasks/NativeChatBackgroundTaskRun'
import { NativeChatSubagentRun } from '../../subagents/NativeChatSubagentRun'
import { useNativeChatCommandFind } from '../../viewport/find/use-native-chat-command-find'
import { NativeChatToolRunIcon } from '../lines/NativeChatToolIcon'
import { NativeChatToolRunCallCounts } from './NativeChatToolRunCallCounts'
import { NativeChatToolRunMemberList } from './NativeChatToolRunMemberList'
import { NativeChatBrowserRunPageButton } from './NativeChatBrowserPageButton'
import { NativeChatImageAttachments } from '../../media/images/NativeChatImageAttachments'
import { NativeChatMcpApps } from '../../mcp-apps/NativeChatMcpApps'
import { nativeChatToolRunViewedImages } from '../../../../../../shared/native-chat/tools/native-chat-tool-viewed-images'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import { handlePulseAnimationStart } from '@/components/ui/shared-animation-clock'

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

type NativeChatToolRunProps = {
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
}

/** Codemode scripts get their own transcript cards; other calls keep the generic run. */
export function NativeChatToolRun(props: NativeChatToolRunProps): React.JSX.Element | null {
  const segments = useMemo(() => partitionCodemodeRun(props.blocks), [props.blocks])
  if (segments === null) {
    return <NativeChatToolRunBody {...props} />
  }
  const hasWork = segments.some((segment) => segment.kind === 'work')
  const hasStandalone =
    (props.subagentGroups ?? NO_SUBAGENT_GROUPS).length > 0 ||
    (props.backgroundTasks ?? NO_BACKGROUND_TASKS).length > 0
  if (!hasWork && !hasStandalone) {
    return (
      <div className={cn(props.followsProse === false ? undefined : 'mt-2', 'flex flex-col gap-2')}>
        {segments.map((segment) => {
          if (segment.kind === 'codemode') {
            return (
              <Fragment key={segment.key}>
                {props.asides?.before.get(segment.call)?.map((element) => (
                  <Fragment key={String(element.key)}>{element}</Fragment>
                ))}
                <NativeChatCodemodeCard
                  call={segment.call}
                  result={segment.result}
                  disclosureKey={
                    props.disclosureId === undefined
                      ? undefined
                      : `codemode:${props.disclosureId}:${segment.lineIdentity}`
                  }
                />
              </Fragment>
            )
          }
          return null
        })}
        {props.asides?.after.map((element) => (
          <Fragment key={String(element.key)}>{element}</Fragment>
        ))}
      </div>
    )
  }
  const firstWorkIndex = segments.findIndex((segment) => segment.kind === 'work')
  return (
    <div className={cn(props.followsProse === false ? undefined : 'mt-2', 'flex flex-col gap-2')}>
      {segments.map((segment, index) => {
        const isLast = index === segments.length - 1
        if (segment.kind === 'codemode') {
          return (
            <Fragment key={segment.key}>
              {props.asides?.before.get(segment.call)?.map((element) => (
                <Fragment key={String(element.key)}>{element}</Fragment>
              ))}
              <NativeChatCodemodeCard
                call={segment.call}
                result={segment.result}
                disclosureKey={
                  props.disclosureId === undefined
                    ? undefined
                    : `codemode:${props.disclosureId}:${segment.lineIdentity}`
                }
              />
              {isLast
                ? props.asides?.after.map((element) => (
                    <Fragment key={String(element.key)}>{element}</Fragment>
                  ))
                : null}
            </Fragment>
          )
        }
        const firstWork = index === firstWorkIndex
        return (
          <NativeChatToolRunBody
            key={segment.key}
            {...props}
            blocks={segment.blocks}
            followsProse={false}
            disclosureId={
              props.disclosureId === undefined
                ? undefined
                : firstWork
                  ? props.disclosureId
                  : `${props.disclosureId}:${segment.key}`
            }
            asides={asidesForBlocks(props.asides, segment.blocks, isLast)}
            subagentGroups={firstWork ? props.subagentGroups : undefined}
            backgroundTasks={firstWork ? props.backgroundTasks : undefined}
          />
        )
      })}
      {!hasWork && hasStandalone ? (
        <NativeChatToolRunBody {...props} blocks={[]} followsProse={false} />
      ) : null}
    </div>
  )
}

function NativeChatToolRunBody({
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
}: NativeChatToolRunProps): React.JSX.Element | null {
  const t = useTranslate()
  const spacing = followsProse ? 'mt-2' : undefined
  // Key reader overrides by controlling disclosure state so returning restores them without mid-render store writes.
  const runKey =
    disclosureId === undefined
      ? undefined
      : `run:${disclosureId}:${expandSignal}:${revealedDiff?.requestId ?? '-'}`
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
  const {
    asks,
    work: headerBlocks,
    askIsActive,
    live,
    callCount,
    fallbackLabel: fallbackKey,
    latestCallLabel,
    latestCallCommand,
    iconName: settledHeaderIcon,
    succeeded: runSucceeded,
    failedCallCount,
    interruptedCallCount
  } = useMemo(
    () => nativeChatToolRunHeader(blocks, { activeTurnIsWorking, trailing }),
    [activeTurnIsWorking, blocks, trailing]
  )
  // A finished lone command names itself instead of "Ran 1 command"; a running one keeps the count, so another call changes no shape.
  const loneCommand = useMemo(() => nativeChatLoneRunCommand(headerBlocks), [headerBlocks])
  const commandWords = live ? null : loneCommand?.text || null
  const rowWords = commandWords ?? latestCallLabel
  // An opened read, search or list line leaves its command out, so Find still needs it in the header.
  const openLineHasCommand = useMemo(() => {
    if (!open || !loneCommand) {
      return false
    }
    const { fullCommand, commandDetail, target } = nativeChatToolLineLabel(loneCommand.call)
    return fullCommand !== null || commandDetail !== null || target === loneCommand.command
  }, [loneCommand, open])
  const undrawnCommand = loneCommand?.command ?? (open ? null : latestCallCommand)
  const found = useNativeChatCommandFind(rowWords, openLineHasCommand ? rowWords : undrawnCommand)
  const viewedImages = useMemo(() => nativeChatToolRunViewedImages(headerBlocks), [headerBlocks])
  const hasAskCall = asks.length > 0
  const askSubject = hasAskCall ? nativeChatAskRunSubject(asks) : null
  const showsHeader = !hasAskCall || callCount > 0
  // Its words read translate(), so key it on `t`.
  const runSentence = recomputeOn([t], () => nativeChatToolRunSentence(headerBlocks, { live }))
  const fallbackLabel =
    fallbackKey === 'result'
      ? t('components.native-chat.tool.result', NATIVE_CHAT_TOOL_ACTIVITY_COPY.result)
      : t('components.native-chat.tool.callCount', '{{count}} tool calls', {
          count: callCount,
          defaultValue_one: '{{count}} tool call'
        })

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
            {/* Keep the collapsed header bounded; the tool detail carries the full command. */}
            <span
              ref={live ? observeOffscreenAnimation : undefined}
              dir={commandWords ? 'auto' : undefined}
              onAnimationStart={live ? handlePulseAnimationStart : undefined}
              className={cn(
                'min-w-0 text-sm leading-relaxed transition-colors',
                commandWords && found === null ? 'truncate' : 'whitespace-normal break-words',
                !commandWords && 'line-clamp-2',
                live
                  ? 'max-w-[72%] shrink-0 agent-working-pulse text-chat-foreground'
                  : 'min-w-0 text-chat-foreground-faint group-hover/tool-run:text-chat-foreground'
              )}
            >
              {(commandWords && found) || commandWords || (runSentence ?? fallbackLabel)}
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
            {latestCallLabel ? (
              <span
                className={cn(
                  'min-w-0 font-sans text-xs text-chat-foreground-faint',
                  found === null ? 'truncate' : 'break-words'
                )}
              >
                {found ?? latestCallLabel}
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
      <NativeChatExpandable deferMount={deferToolRunMount} open={open && showsHeader}>
        <NativeChatToolRunMemberList
          blocks={blocks}
          headerBlocks={headerBlocks}
          openedCommand={loneCommand?.call}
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
