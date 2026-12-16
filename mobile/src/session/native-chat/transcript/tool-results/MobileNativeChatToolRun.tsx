import { useContext, useMemo } from 'react'
import { Animated, Pressable, Text, useWindowDimensions, View } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import { useWorkingPulse } from '../../../../components/motion/use-working-motion'
import { MobileNativeChatReplyRevealsContext } from './mobile-native-chat-reply-reveals'
import {
  nativeChatToolActivityCopy,
  nativeChatToolCallCount
} from './native-chat-tool-activity-copy'
import { nativeChatToolRunWords } from './native-chat-tool-run-words'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { nativeChatToolLineIdentity } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-line-identity'
import { pairNativeChatToolResults } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-pairing'
import { nativeChatToolRunHeader } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-run-header'
import { nativeChatToolRunSentence } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-run-sentence'
import { buildEditCards } from '../../../../../../src/shared/native-chat/tools/native-chat-edit-cards'
import type {
  NativeChatBlock,
  NativeChatToolCallBlock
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
import { mobileNativeChatMemberId } from '../viewport/mobile-native-chat-reading-place'
import type {
  MobileNativeChatToolRunAsides,
  MobileNativeChatToolRunProps
} from './mobile-native-chat-tool-run-props'
import { useThemedStyles } from '../../../../theme/themed-styles'

const LATEST_CALL_MIN_WIDTH = 360

// Keep one header element so live-to-settled changes cannot remount it.
function PulsingText({
  pulsing,
  style,
  children
}: {
  pulsing: boolean
  style?: React.ComponentProps<typeof Animated.Text>['style']
  children: React.ReactNode
}): React.JSX.Element {
  // The transcript's one Reduce Motion read; without it (unknown) the header holds still.
  const reducedMotion = useContext(MobileNativeChatReplyRevealsContext)?.reducedMotion ?? true
  const pulse = useWorkingPulse(pulsing && !reducedMotion)
  return (
    <Animated.Text ref={pulse.ref} style={[style, pulse.style]} numberOfLines={2}>
      {children}
    </Animated.Text>
  )
}

export function ToolRun({
  blocks,
  disclosureId,
  asides,
  activeTurnIsWorking,
  trailing,
  awaitingAnswer = false,
  previousTodoWrite,
  previousUpdatePlan,
  fontScale = 1,
  viewedImages
}: MobileNativeChatToolRunProps): React.JSX.Element {
  const styles = useThemedStyles(toolStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  // On a narrow phone the latest call's preview would cut to a stub beside the sentence.
  const showsLatest = useWindowDimensions().width >= LATEST_CALL_MIN_WIDTH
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
  const [open, setOpen] = useMobileNativeChatDisclosure(runKey, false, !live)
  const sentence = nativeChatToolRunSentence(
    header.work,
    { live },
    nativeChatToolRunWords(t, locale)
  )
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

  return (
    <View style={styles.run} testID={mobileNativeChatMemberId('run')}>
      {/* Keep one button through live/settled states so accessibility focus survives. */}
      <Pressable
        style={({ pressed }) => [styles.header, pressed && pressedStyle]}
        onPress={() => setOpen(!open)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLiveRegion="polite"
      >
        {headerIcon ? (
          <View style={styles.glyphSlot}>
            <MobileNativeChatToolGlyph name={headerIcon} size={iconSize} color={colors.textMuted} />
          </View>
        ) : null}
        <PulsingText
          pulsing={live}
          style={[styles.headerSentence, type.row, live && styles.headerSentenceLive]}
        >
          {sentence ?? fallbackLabel}
        </PulsingText>
        {marks.length > 0 ? (
          <Text style={[styles.lineMeta, styles.headerMarks, type.meta]} numberOfLines={1}>
            {` · ${marks.join(', ')}`}
          </Text>
        ) : null}
        {latestCallLabel && showsLatest ? (
          <Text style={[styles.headerLatest, type.meta]} numberOfLines={1}>
            {latestCallLabel}
          </Text>
        ) : null}
        <View style={open ? styles.caretOpen : undefined}>
          <ChevronRight size={14 * fontScale} color={colors.textMuted} strokeWidth={2} />
        </View>
      </Pressable>
      {/* A read's result is the image the agent saw, so it shows without opening the run. */}
      {viewedImages ? <View style={styles.viewedImages}>{viewedImages}</View> : null}
      {open ? (
        <View style={styles.members}>
          <ToolRunMemberList
            blocks={blocks}
            previousTodoWrite={previousTodoWrite}
            previousUpdatePlan={previousUpdatePlan}
            disclosureId={disclosureId}
            asides={asides}
            fontScale={fontScale}
          />
        </View>
      ) : null}
    </View>
  )
}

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
  const seen = new Map<string, number>()
  // Stable member keys preserve reading position and card state when older calls join above.
  const memberSeen = new Map<string, number>()
  const memberIdentity = (block: NativeChatBlock) =>
    nativeChatToolLineIdentity(block, memberSeen, true)
  const member = (block: NativeChatBlock): React.ReactNode => {
    const taskList = taskLists.rows.get(block)
    if (taskList) {
      const id = memberIdentity(block)
      return (
        <View key={`tasks:${id}`} testID={mobileNativeChatMemberId(id)}>
          <MobileNativeChatTaskList
            {...taskList}
            fontScale={fontScale}
            disclosureKey={disclosureId === undefined ? undefined : `tasks:${disclosureId}:${id}`}
          />
        </View>
      )
    }
    const edit = editCards.get(block)
    if (edit) {
      const id = memberIdentity(block)
      return (
        <View key={`edit:${id}`} testID={mobileNativeChatMemberId(id)}>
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
    }
    if (
      taskLists.consumedResults.has(block) ||
      consumedResults.has(block) ||
      pairedResults.has(block) ||
      (block.type !== 'tool-call' && block.type !== 'tool-result')
    ) {
      return null
    }
    const lineIdentity = nativeChatToolLineIdentity(block, seen, true)
    return (
      <MobileNativeChatToolLine
        key={lineIdentity}
        memberId={mobileNativeChatMemberId(memberIdentity(block))}
        block={block}
        result={block.type === 'tool-call' ? resultByCall.get(block) : undefined}
        disclosureKey={
          disclosureId === undefined ? undefined : `line:${disclosureId}:${lineIdentity}`
        }
        fontScale={fontScale}
      />
    )
  }

  return (
    <>
      {/* Keep one keyed list so adding the first aside cannot remount tool lines. */}
      {blocks.flatMap((block) => [...(asides?.before.get(block) ?? []), member(block)])}
      {asides?.after}
    </>
  )
}
