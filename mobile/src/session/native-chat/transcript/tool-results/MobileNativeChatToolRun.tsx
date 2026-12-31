import { memo, useContext, useMemo } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { DisclosureChevron } from '../../../../components/list/DisclosureChevron'
import { MobileNativeChatBreathing } from '../messages/MobileNativeChatBreathing'
import {
  nativeChatToolActivityCopy,
  nativeChatToolCallCount
} from './native-chat-tool-activity-copy'
import { nativeChatToolRunWords } from './native-chat-tool-run-words'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { nativeChatToolLineIdentity } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-line-identity'
import { isShellActivityToolCall } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-icon'
import { pairNativeChatToolResults } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-pairing'
import { nativeChatToolRunHeader } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-run-header'
import { nativeChatToolRunSentence } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-run-sentence'
import { nativeChatCommandDescription } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-input-text'
import { callsWithDiffRow } from '../../../../../../src/shared/native-chat/tools/native-chat-companion-diff'
import { buildEditCards } from '../../../../../../src/shared/native-chat/tools/native-chat-edit-cards'
import {
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatToolCallBlock
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { buildNativeChatTaskListRows } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list-history'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatToolGlyph } from './MobileNativeChatToolIcon'
import { MobileNativeChatToolLine } from './MobileNativeChatToolLine'
import { MobileNativeChatDiffCard } from './MobileNativeChatDiffCard'
import { MobileNativeChatTaskList } from '../../input/tasks/MobileNativeChatTaskList'
import { useMobileNativeChatDisclosure } from '../viewport/mobile-native-chat-disclosure-store'
import { TOOL_GLYPH_SIZE, toolStylesSheet, toolType } from './mobile-native-chat-tool-styles'
import { MobileNativeChatLeaveTailContext } from '../viewport/mobile-native-chat-leave-tail-context'
import { mobileNativeChatMemberId } from '../viewport/mobile-native-chat-reading-place'
import type {
  MobileNativeChatToolRunAsides,
  MobileNativeChatToolRunProps
} from './mobile-native-chat-tool-run-props'
import { useThemedStyles } from '../../../../theme/themed-styles'

export const ToolRun = memo(function ToolRun({
  blocks,
  disclosureId,
  asides,
  activeTurnIsWorking,
  trailing,
  awaitingAnswer = false,
  previousTodoWrite,
  previousUpdatePlan,
  fontScale = 1,
  viewedImages,
  flat = false
}: MobileNativeChatToolRunProps): React.JSX.Element {
  const styles = useThemedStyles(toolStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const runKey = disclosureId === undefined ? undefined : `run:${disclosureId}`
  const header = useMemo(
    () =>
      nativeChatToolRunHeader(blocks, {
        activeTurnIsWorking,
        trailing,
        askPending: awaitingAnswer
      }),
    [activeTurnIsWorking, awaitingAnswer, blocks, trailing]
  )
  const { live, latestCallLabel, iconName: headerIcon } = header
  // A run with a failure opens, so the failed step and its last output line show without a tap.
  const [open, setOpen] = useMobileNativeChatDisclosure(runKey, header.failedCallCount > 0)
  const leaveTail = useContext(MobileNativeChatLeaveTailContext)
  const words = nativeChatToolRunWords(t, locale)
  const calls = header.work.filter(isToolCallBlock)
  const sentence = nativeChatToolRunSentence(header.work, { live }, words)
  const latestCall = live ? calls.at(-1) : undefined
  const latestWords =
    (latestCall ? nativeChatCommandDescription(latestCall.input) : null) ??
    (latestCallLabel || null)
  const failed = header.failedCallCount > 0
  const fallbackLabel =
    header.fallbackLabel === 'result'
      ? nativeChatToolActivityCopy(t).result
      : nativeChatToolCallCount(t, header.callCount)
  const marks = [
    header.failedCallCount > 0
      ? nativeChatToolActivityCopy(t, { value0: header.failedCallCount }).failedCount
      : null,
    header.interruptedCallCount > 0
      ? nativeChatToolActivityCopy(t, { value0: header.interruptedCallCount }).interruptedCount
      : null
  ].filter((mark) => mark !== null)
  const type = toolType(fontScale)
  const iconSize = TOOL_GLYPH_SIZE * fontScale
  const members = (
    <ToolRunMemberList
      blocks={blocks}
      previousTodoWrite={previousTodoWrite}
      previousUpdatePlan={previousUpdatePlan}
      disclosureId={disclosureId}
      asides={asides}
      fontScale={fontScale}
    />
  )
  if (flat && (calls.length < 2 || !calls.some(isShellActivityToolCall))) {
    const interruptedCopy =
      header.interruptedCallCount > 0
        ? nativeChatToolActivityCopy(t, { value0: header.interruptedCallCount })
        : null
    // Its steps sit on the transcript's own columns, one per line, in the order they ran.
    return (
      <View testID={mobileNativeChatMemberId('run')}>
        {viewedImages ? <View style={styles.viewedImages}>{viewedImages}</View> : null}
        {members}
        {interruptedCopy ? (
          <Text
            style={[styles.lineMeta, styles.flatInterrupted, type.meta]}
            numberOfLines={1}
            accessibilityLabel={interruptedCopy.interruptedCallsLabel}
          >
            {interruptedCopy.interruptedCount}
          </Text>
        ) : null}
      </View>
    )
  }

  return (
    <View style={styles.run} testID={mobileNativeChatMemberId('run')}>
      {/* Keep one button through live/settled states so accessibility focus survives. */}
      <Pressable
        style={({ pressed }) => [styles.header, pressed && pressedStyle]}
        onPress={() => {
          leaveTail?.(!open, live)
          setOpen(!open)
        }}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLiveRegion="polite"
      >
        {/* The step running now breathes, glyph and words, in place of a spinner. */}
        {headerIcon ? (
          <MobileNativeChatBreathing active={live} style={styles.glyphSlot}>
            <MobileNativeChatToolGlyph
              name={failed ? 'alert' : headerIcon}
              size={iconSize}
              color={failed ? colors.statusRed : colors.textMuted}
            />
          </MobileNativeChatBreathing>
        ) : null}
        {/* While it runs, the run says the step it is on; settled, what it did. */}
        <MobileNativeChatBreathing active={live} style={HEADER_WORDS}>
          <Text
            style={[
              type.row,
              styles.headerSentence,
              live && latestWords && styles.headerSentenceLive
            ]}
            numberOfLines={1}
          >
            {(live ? latestWords : null) ?? sentence ?? fallbackLabel}
          </Text>
        </MobileNativeChatBreathing>
        {marks.length > 0 ? (
          <Text
            style={[styles.lineMeta, styles.headerMarks, type.meta, failed && styles.errorText]}
            numberOfLines={1}
          >
            {` · ${marks.join(', ')}`}
          </Text>
        ) : null}

        <View style={styles.rowEnd}>
          <DisclosureChevron expanded={open} collapsedDeg={0} expandedDeg={90}>
            <ChevronRight size={14 * fontScale} color={colors.textMuted} strokeWidth={2} />
          </DisclosureChevron>
        </View>
      </Pressable>
      {/* A read's result is the image the agent saw, so it shows without opening the run. */}
      {viewedImages ? <View style={styles.viewedImages}>{viewedImages}</View> : null}
      {open ? <View style={styles.members}>{members}</View> : null}
    </View>
  )
})

// Mount pairing only while open so collapsed runs avoid its work.
function ToolRunMemberList({
  blocks,
  disclosureId,
  asides,
  previousTodoWrite,
  previousUpdatePlan,
  fontScale
}: {
  blocks: NativeChatBlock[]
  disclosureId?: string
  asides?: MobileNativeChatToolRunAsides
  previousTodoWrite?: NativeChatToolCallBlock
  previousUpdatePlan?: NativeChatToolCallBlock
  fontScale: number
}): React.JSX.Element {
  const taskLists = useMemo(
    () =>
      buildNativeChatTaskListRows(blocks, {
        todowrite: previousTodoWrite,
        update_plan: previousUpdatePlan
      }),
    [blocks, previousTodoWrite, previousUpdatePlan]
  )
  const { editCards, consumedResults } = useMemo(() => buildEditCards(blocks), [blocks])
  const { resultByCall, pairedResults } = useMemo(() => pairNativeChatToolResults(blocks), [blocks])
  const shownAsDiff = useMemo(() => callsWithDiffRow(blocks), [blocks])
  const seen = new Map<string, number>()
  // Stable member keys preserve reading position and card state when older calls join above.
  const memberSeen = new Map<string, number>()
  const memberIdentity = (block: NativeChatBlock) =>
    nativeChatToolLineIdentity(block, memberSeen, true)
  const member = (block: NativeChatBlock): React.ReactNode[] => {
    const taskList = taskLists.rows.get(block)
    if (taskList) {
      const id = memberIdentity(block)
      return [
        <View key={`tasks:${id}`} testID={mobileNativeChatMemberId(id)}>
          <MobileNativeChatTaskList
            {...taskList}
            fontScale={fontScale}
            disclosureKey={disclosureId === undefined ? undefined : `tasks:${disclosureId}:${id}`}
          />
        </View>
      ]
    }
    const edit = editCards.get(block)
    if (edit) {
      const id = memberIdentity(block)
      const isBashCall = block.type === 'tool-call' && block.name === 'Bash'
      const lineIdentity = isBashCall ? nativeChatToolLineIdentity(block, seen, true) : null
      const cards = (
        <View key={`edit:${id}`} testID={mobileNativeChatMemberId(isBashCall ? `${id}:files` : id)}>
          {edit.files.map((file, fileIndex) => (
            <MobileNativeChatDiffCard
              key={`${id}:${fileIndex}`}
              file={file}
              rootIdentity={`diff:${id}:${fileIndex}`}
              disclosureKey={
                disclosureId === undefined ? undefined : `diff:${disclosureId}:${id}:${fileIndex}`
              }
              fontScale={fontScale}
            />
          ))}
        </View>
      )
      if (!isBashCall || lineIdentity === null) {
        return [cards]
      }
      return [
        <MobileNativeChatToolLine
          key={lineIdentity}
          memberId={mobileNativeChatMemberId(id)}
          block={block}
          result={resultByCall.get(block)}
          disclosureKey={
            disclosureId === undefined ? undefined : `line:${disclosureId}:${lineIdentity}`
          }
          fontScale={fontScale}
        />,
        cards
      ]
    }
    if (
      taskLists.consumedResults.has(block) ||
      consumedResults.has(block) ||
      pairedResults.has(block) ||
      (block.type !== 'tool-call' && block.type !== 'tool-result')
    ) {
      return []
    }
    const lineIdentity = nativeChatToolLineIdentity(block, seen, true)
    return [
      <MobileNativeChatToolLine
        key={lineIdentity}
        memberId={mobileNativeChatMemberId(memberIdentity(block))}
        block={block}
        result={block.type === 'tool-call' ? resultByCall.get(block) : undefined}
        hasDiffRow={shownAsDiff.has(block)}
        disclosureKey={
          disclosureId === undefined ? undefined : `line:${disclosureId}:${lineIdentity}`
        }
        fontScale={fontScale}
      />
    ]
  }

  return (
    <>
      {/* Keep one keyed list so adding the first aside cannot remount tool lines. */}
      {blocks.flatMap((block) => [...(asides?.before.get(block) ?? []), ...member(block)])}
      {asides?.after}
    </>
  )
}

// Holds the sentence so it can breathe while it runs and still shrink before the marks.
const HEADER_WORDS = { flexShrink: 1, minWidth: 0 } as const
