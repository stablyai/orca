import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Animated,
  Platform,
  StyleSheet,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance
} from 'react-native'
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
import { Pressable, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { ICON_STROKE } from '../../../../ui/icon'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import {
  paperText,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT,
  transcriptPressed,
  zoomedText
} from '../messages/mobile-native-chat-message-styles'
import { MobileNativeChatToolGlyph } from './MobileNativeChatToolIcon'
import { MobileNativeChatToolLine } from './MobileNativeChatToolLine'
import { MobileNativeChatDiffCard } from './MobileNativeChatDiffCard'
import { MobileNativeChatTaskList } from '../../input/tasks/MobileNativeChatTaskList'
import { MobileNativeChatOpenedDetailContext } from '../../visual/mobile-native-chat-opened-detail'
import {
  MAX_DISCLOSURES,
  MobileNativeChatDisclosureContext,
  useMobileNativeChatDisclosure
} from '../viewport/mobile-native-chat-disclosure-store'
import { TOOL_GLYPH_SIZE } from './mobile-native-chat-tool-styles'
import { mobileNativeChatMemberId } from '../viewport/mobile-native-chat-reading-place'
import { MobileNativeChatOwnedScrollView } from '../viewport/MobileNativeChatOwnedScrollView'
import type {
  MobileNativeChatToolRunAsides,
  MobileNativeChatToolRunProps
} from './mobile-native-chat-tool-run-props'

/** Desktop's 18rem: an opened run lists this much before it scrolls in place. */
const MEMBERS_MIN_HEIGHT = 288
const FOLLOW_REARM_PX = 24
const TABULAR = { fontVariant: ['tabular-nums'] } as const
const CARET_OPEN = { transform: [{ rotate: '90deg' }] } as const
// The rule runs down the middle of the header's glyph slot; member glyphs start on the words' column.
const MEMBERS = {
  marginLeft: TRANSCRIPT_GLYPH_SLOT / 2,
  marginTop: 2,
  paddingLeft: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT / 2 - StyleSheet.hairlineWidth,
  borderLeftWidth: StyleSheet.hairlineWidth
} as const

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

function ToolRunMembers({
  followKey,
  startsAtEnd,
  memoryKey,
  owner,
  children
}: {
  // Follow only new work, not a reader opening existing detail.
  followKey: number
  startsAtEnd: boolean
  memoryKey?: string
  owner?: string
  children: React.ReactNode
}): React.JSX.Element {
  const colors = useUiColors()
  const { height } = useWindowDimensions()
  const store = useContext(MobileNativeChatDisclosureContext)
  const runScroll = store?.runScroll
  const owned = Platform.OS === 'web' && store !== null
  const [remembered] = useState(() =>
    memoryKey === undefined ? undefined : runScroll?.get(memoryKey)
  )
  const scroller = useRef<ScrollViewInstance>(null)
  const followsEnd = useRef(remembered?.followsEnd ?? startsAtEnd)
  const pendingRestore = useRef(remembered !== undefined && !remembered.followsEnd)
  // Decide follow in the work update so later detail expansion cannot inherit it.
  useLayoutEffect(() => {
    if (!owned && followsEnd.current) {
      scroller.current?.scrollToEnd({ animated: false })
    }
  }, [followKey, owned])
  const details = useRef(new Map<string, number>())
  const [openedHeight, setOpenedHeight] = useState(0)
  const reportDetail = useCallback((detailId: string, detailHeight: number | null) => {
    if (detailHeight === null) {
      details.current.delete(detailId)
    } else {
      details.current.set(detailId, detailHeight)
    }
    let total = 0
    for (const value of details.current.values()) {
      total += value
    }
    setOpenedHeight(total)
  }, [])
  const onScroll = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent
    followsEnd.current =
      contentSize.height - contentOffset.y - layoutMeasurement.height <= FOLLOW_REARM_PX
    if (!owned && runScroll && memoryKey !== undefined) {
      runScroll.delete(memoryKey)
      runScroll.set(memoryKey, { top: contentOffset.y, followsEnd: followsEnd.current })
      if (runScroll.size > MAX_DISCLOSURES) {
        const oldest = runScroll.keys().next().value
        if (oldest !== undefined) {
          runScroll.delete(oldest)
        }
      }
    }
  }
  // Restore the saved offset only after content layout exists.
  const onContentSizeChange = () => {
    if (!owned && pendingRestore.current && remembered) {
      pendingRestore.current = false
      scroller.current?.scrollTo({ y: remembered.top, animated: false })
    }
  }
  return (
    <MobileNativeChatOpenedDetailContext.Provider value={reportDetail}>
      <MobileNativeChatOwnedScrollView
        positionKey={memoryKey ?? `run:${owner ?? 'local'}`}
        rootIdentity={`run:${owner ?? 'local'}`}
        owner={owner}
        initialFollow={startsAtEnd}
        followKey={followKey}
        ref={scroller}
        style={[
          MEMBERS,
          { borderLeftColor: colors.separator },
          { maxHeight: Math.min(height / 2, MEMBERS_MIN_HEIGHT + openedHeight) }
        ]}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={32}
        onScroll={onScroll}
        onContentSizeChange={onContentSizeChange}
      >
        {children}
      </MobileNativeChatOwnedScrollView>
    </MobileNativeChatOpenedDetailContext.Provider>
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
  const colors = useUiColors()
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const runKey = disclosureId === undefined ? undefined : `run:${disclosureId}`
  const [open, setOpen] = useMobileNativeChatDisclosure(runKey, false)
  const asideCount = asides
    ? asides.after.length +
      Array.from(asides.before.values()).reduce((count, rows) => count + rows.length, 0)
    : 0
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
  const zoom = zoomedText('footnote', fontScale)
  const iconSize = TOOL_GLYPH_SIZE * fontScale

  return (
    <View className="mt-1" testID={mobileNativeChatMemberId('run')}>
      {/* Keep one button through live/settled states so accessibility focus survives. 32 pt like the
          reasoning toggle and live line: dense, with the whole width as the target. */}
      <Pressable
        className="-my-1.5 min-h-11 flex-row items-center gap-2 py-1.5"
        style={({ pressed }) => pressed && transcriptPressed}
        onPress={() => setOpen(!open)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLiveRegion="polite"
      >
        {headerIcon ? (
          <View className="w-6 items-center justify-center">
            <MobileNativeChatToolGlyph
              name={headerIcon}
              size={iconSize}
              color={colors.mutedForeground}
            />
          </View>
        ) : null}
        <PulsingText
          pulsing={live}
          style={[
            paperText('footnote', fontScale),
            live
              ? { color: colors.foreground, flexShrink: 0, maxWidth: '72%' }
              : { color: colors.mutedForeground, flexShrink: 1 }
          ]}
        >
          {sentence ?? fallbackLabel}
        </PulsingText>
        {marks.length > 0 ? (
          <Text
            variant="footnote"
            tone="muted"
            className="shrink-0"
            style={[TABULAR, zoom]}
            numberOfLines={1}
          >
            {` · ${marks.join(', ')}`}
          </Text>
        ) : null}
        {latestCallLabel ? (
          <Text variant="footnote" tone="muted" className="shrink" style={zoom} numberOfLines={1}>
            {latestCallLabel}
          </Text>
        ) : null}
        <View style={open ? CARET_OPEN : undefined}>
          <ChevronRight
            size={16 * fontScale}
            color={colors.mutedForeground}
            strokeWidth={ICON_STROKE}
          />
        </View>
      </Pressable>
      {/* A read's result is the image the agent saw, so it shows without opening the run. */}
      {viewedImages ? <View className="mt-1 flex-row flex-wrap gap-2">{viewedImages}</View> : null}
      {open ? (
        <ToolRunMembers
          followKey={blocks.length + asideCount}
          startsAtEnd={live}
          memoryKey={runKey}
          owner={disclosureId}
        >
          <ToolRunMemberList
            blocks={blocks}
            previousTodoWrite={previousTodoWrite}
            previousUpdatePlan={previousUpdatePlan}
            disclosureId={disclosureId}
            asides={asides}
            fontScale={fontScale}
          />
        </ToolRunMembers>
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
