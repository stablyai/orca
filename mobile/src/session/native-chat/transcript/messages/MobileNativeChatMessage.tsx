import { memo, useCallback, useContext, useLayoutEffect, useMemo, useRef } from 'react'
import { MobileNativeChatUnsentNoticeUpdate } from './MobileNativeChatUnsentNoticeUpdate'
import { Text, View, type GestureResponderEvent } from 'react-native'
import { MobileNativeChatLongPressContent as Content } from '../message-content/MobileNativeChatLongPressContent'
import { splitNativeChatBlocks } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-fold'
import { nativeChatToolRunViewedImages } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-viewed-images'
import { selectActiveToolCall } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-activity'
import * as Chat from '../../../../../../src/shared/native-chat/native-chat-types'
import { withoutSubagentGroupTwins } from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import { isNativeChatThought } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-narration'
import { deriveNativeChatRowContent } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-row-content'
import { MobileNativeChatReasoningRow } from '../message-content/MobileNativeChatReasoningRow'
import { useMobileNativeChatRunAsides } from '../use-mobile-native-chat-run-asides'
import { mobileNativeChatRowId } from '../viewport/mobile-native-chat-reading-place'
import { nativeChatWorkRunEntries } from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-work-run'
import { MobileNativeChatTurnStatus } from './MobileNativeChatTurnStatus'
import { MobileNativeChatSystemLead } from './MobileNativeChatSystemLead'
import { mobileNativeChatBotCardRow } from '../bot-cards/mobile-native-chat-bot-card-row'
import { useMobileFoldedIntoBotRequest } from '../bot-cards/mobile-bot-request-folded-mail'
import { MobileNativeChatTookOverRow } from '../MobileNativeChatBotRowNotes'
import { mobileNativeChatBotItemRow } from './MobileNativeChatBotItemNoteRow'
import {
  MobileNativeChatRowOverlaysContext,
  type MobileNativeChatRowActionsOptions
} from '../message-actions/mobile-native-chat-row-overlays'
import {
  isOwnUserMessage,
  userTextBlockOffsets
} from '../message-actions/mobile-native-chat-message-quote'
import { readMobileNativeChatPressQuoteTarget } from '../message-actions/mobile-native-chat-press-target'
import { MobileNativeChatUserMessageFold } from '../message-content/MobileNativeChatUserMessageFold'
import { TextAttachmentActions } from '../message-actions/MobileNativeChatTextAttachmentActions'
import { MobileNativeChatMessageMeta } from './MobileNativeChatMessageMeta'
import { MobileNativeChatAwaitingInputRow } from './MobileNativeChatAwaitingInputRow'
import { MobileNativeChatResolutionReceipt } from './MobileNativeChatResolutionReceipt'
import {
  nativeChatAskRunBlocks,
  nativeChatAskRunSubject
} from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-row'
import { MobileNativeChatSubagentGroup } from './MobileNativeChatSubagentGroup'
import { MobileNativeChatBackgroundTaskRun } from './MobileNativeChatBackgroundTaskRun'
import { withoutBackgroundTaskRows } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-background-task-row'
import { ToolRun } from '../tool-results/MobileNativeChatToolRun'
import {
  mobileNativeChatRowIsBarOnly,
  type MobileNativeChatMessageProps
} from './mobile-native-chat-message-props'
import { chatMetaType, stylesSheet } from './mobile-native-chat-message-styles'
import {
  mobileNativeChatGap,
  mobileNativeChatRowParts
} from '../projection/mobile-native-chat-row-gaps'
import { MobileNativeChatAgentMessageCard } from '../agent-messages/MobileNativeChatAgentMessageCard'
import { mobileAutomationRow } from '../MobileAutomationSavedRow'
import { MobileNativeChatVisualContext } from '../../visual/mobile-native-chat-visual-context'
import { useMobileNativeChatFullMessage } from '../message-content/MobileNativeChatFullContent'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatAnswerProse } from '../message-content/MobileNativeChatAnswerProse'
import { Prose, userProseText } from '../message-content/MobileNativeChatProse'
import { mobileNativeChatViewedImages } from './mobile-native-chat-viewed-images'
import * as Marks from './MobileNativeChatUserMessageMarks'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { slackMirrorPostMarked } from '../../slack-mirror/MobileSlackMirrorPost'

const ASK_PROMPT_TARGET = { kind: 'ask' } as const

function longPressActionOptions(
  message: Chat.NativeChatMessage,
  rewindable: true | undefined,
  event?: GestureResponderEvent,
  containerHeight?: number
): MobileNativeChatRowActionsOptions | undefined {
  const quoteTarget = isOwnUserMessage(message)
    ? readMobileNativeChatPressQuoteTarget(event, containerHeight)
    : undefined
  return rewindable || quoteTarget
    ? { ...(rewindable ? { rewindable } : {}), ...(quoteTarget ? { quoteTarget } : {}) }
    : undefined
}

function userBlockSourceOffset(
  message: Chat.NativeChatMessage,
  groupPostText: string | undefined,
  rawText: string,
  drawnText: string,
  sourceOffset?: number
): number | undefined {
  return groupPostText === undefined && message.drawnMarkdown === undefined && drawnText === rawText
    ? sourceOffset
    : undefined
}

function MobileNativeChatMessageImpl({
  message: rowMessage,
  groupPostText,
  rowKey,
  runOwner,
  mayStillGrow = false,
  previousTodoWrite,
  previousUpdatePlan,
  fontScale = 1,
  turnStatus,
  turnStatusAbove = false,
  turnStatusWithin = false,
  turnStatusLive = false,
  turnStatusGap = 0,
  turnSummary,
  beforeActions,
  turnEffects,
  effectPlace,
  turnExpanded,
  turnKey,
  rewindable,
  onToggleTurn,
  activeTurnIsWorking,
  trailingRun,
  workRun,
  joinsWorkRun = false,
  foldedAway = false,
  openReasoning,
  structuredActivityUi = false,
  reasoningIsLive = false,
  reasoningExpanded,
  onToggleReasoning,
  unsentNotice,
  unsentHostUpdate = false,
  receipt,
  awaiting,
  userMessageOpen,
  onToggleUserMessage,
  withoutMeta,
  foldedIntoRequest: foldedIntoRequestProp
}: MobileNativeChatMessageProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const {
    shown: message,
    showFull,
    recovery
  } = useMobileNativeChatFullMessage(rowMessage, fontScale)
  const agentFrom = message.role === 'user' || message.agentStart ? message.from : undefined
  const foldedFromStore = useMobileFoldedIntoBotRequest(
    foldedIntoRequestProp === undefined ? agentFrom : undefined
  )
  const foldedIntoRequest = foldedIntoRequestProp ?? foldedFromStore
  const isUser = message.role === 'user' && !agentFrom
  const isReasoning = isNativeChatThought(message)
  const { prose, tools: blocksOfTools } = splitNativeChatBlocks(message.blocks)
  const { asks, unansweredAsks, work: ownTools } = nativeChatAskRunBlocks(blocksOfTools)
  const { openActions: openSheet } = useContext(MobileNativeChatRowOverlaysContext)
  const run = useMemo(() => (workRun ? nativeChatWorkRunEntries(workRun) : null), [workRun])
  const tools = run?.blocks ?? ownTools
  const asides = useMobileNativeChatRunAsides(run, {
    t,
    fontScale,
    live: activeTurnIsWorking === true,
    openReasoning,
    onToggleReasoning,
    openSheet
  })
  // Asks and prose read no files, so the run's own blocks or this message's give the same images.
  const viewedImages = useMemo(
    () => nativeChatToolRunViewedImages(run?.blocks ?? message.blocks),
    [run, message.blocks]
  )
  // Task rows replace their plain-text twins, which the host writes for readers without task blocks.
  const { backgroundTasks } = deriveNativeChatRowContent(message.blocks)
  const drawnProse = isReasoning
    ? []
    : withoutSubagentGroupTwins(
        backgroundTasks.length > 0 ? withoutBackgroundTaskRows(prose) : prose
      )
  const isSystem = message.role === 'system'
  const showToolRun = tools.length > 0
  const askPending = structuredActivityUi
    ? selectActiveToolCall(unansweredAsks, { activeTurnIsWorking }) !== null
    : unansweredAsks.length > 0
  const askRow =
    asks.length > 0 ? (
      <MobileNativeChatAwaitingInputRow
        subject={nativeChatAskRunSubject(asks)}
        pending={askPending}
        promptTarget={ASK_PROMPT_TARGET}
        fontScale={fontScale}
        listsQuestions={false}
        disclosureKey={`ask:${rowKey ?? message.id}`}
      />
    ) : null
  // A ref keeps the memoized Markdown context stable as the message streams.
  const pressedMessage = useRef(message)
  useLayoutEffect(() => {
    pressedMessage.current = message
  }, [message])
  const openActions = useCallback(
    (event?: GestureResponderEvent, containerHeight?: number) =>
      openSheet(
        pressedMessage.current,
        'longPress',
        longPressActionOptions(pressedMessage.current, rewindable, event, containerHeight)
      ),
    [openSheet, rewindable]
  )
  // Long-press opens the message's actions everywhere; Select text is one of them.
  const onLongPress = openActions
  const bubbleStyle = [styles.content, isUser && styles.userBubble]
  const around = isUser ? slackMirrorPostMarked(message) : undefined
  const renderVisual = useContext(MobileNativeChatVisualContext) ?? undefined
  const growingBlock =
    message.role === 'assistant' && mayStillGrow && activeTurnIsWorking === true
      ? message.blocks.at(-1)
      : undefined

  const statusRow = turnStatus ? (
    <View
      style={turnStatusAbove ? { paddingBottom: turnStatusGap } : { paddingTop: turnStatusGap }}
    >
      <MobileNativeChatTurnStatus
        startedAt={turnStatus.startedAt}
        workedSeconds={turnStatus.workedSeconds}
        verdict={turnStatus.verdict}
        expanded={turnExpanded ?? false}
        fontScale={fontScale}
        onToggleExpanded={turnKey && onToggleTurn ? () => onToggleTurn(turnKey) : undefined}
        live={turnStatusLive}
        summary={turnSummary}
      />
    </View>
  ) : null
  const rowId = rowKey ?? message.id
  const withStatus = (row: React.ReactNode) => (
    <>
      {turnStatusAbove ? statusRow : null}
      {row}
      {turnStatusAbove ? null : statusRow}
    </>
  )
  if (effectPlace === 'row' && !receipt) {
    return withStatus(null)
  }
  const botRow = mobileNativeChatBotCardRow(message, rowId, fontScale, foldedIntoRequest, styles)
  if (botRow) {
    return botRow
  }
  // A hand-over: its divider, then any goal as the owner's message (the projection gave it those words).
  const tookOver = message.orcaNotice === 'took-over' ? message.tookOver : undefined
  if (message.orcaNotice === 'took-over' && !tookOver?.goal) {
    return tookOver ? (
      <MobileNativeChatTookOverRow {...{ rowId, fontScale }} workspace={tookOver.workspace} />
    ) : (
      <View testID={mobileNativeChatRowId(rowId)} />
    )
  }
  const automationRow = mobileAutomationRow(message, isUser, rowKey, fontScale)
  if (automationRow) {
    return automationRow
  }
  const botItemRow = receipt
    ? null
    : mobileNativeChatBotItemRow(message, rowId, fontScale, effectPlace === 'items')
  // Keep answered receipts visible even when their tool run folds away; turn marks draw only their bar.
  const barOnly = mobileNativeChatRowIsBarOnly({ message, joinsWorkRun, foldedAway, receipt })
  if (barOnly || botItemRow) {
    return withStatus(barOnly ? null : botItemRow)
  }
  if (receipt) {
    return withStatus(
      <View style={styles.row} testID={mobileNativeChatRowId(rowId)}>
        <MobileNativeChatResolutionReceipt
          body={receipt}
          awaiting={awaiting}
          itemId={message.id}
          disclosureKey={`receipt:${rowId}`}
          fontScale={fontScale}
        />
      </View>
    )
  }
  if (isReasoning && !workRun) {
    const markdown = deriveNativeChatRowContent(message.blocks).markdown
    const draws = markdown.trim().length > 0 && !reasoningIsLive
    return withStatus(
      draws && (
        <View style={styles.row} testID={mobileNativeChatRowId(rowId)}>
          <MobileNativeChatReasoningRow
            t={t}
            message={message}
            markdown={markdown}
            fontScale={fontScale}
            live={activeTurnIsWorking === true}
            expanded={reasoningExpanded}
            onToggle={onToggleReasoning}
            onLongPress={onLongPress}
          />
          {showFull}
        </View>
      )
    )
  }
  const isChatTurn = message.role === 'user' || message.role === 'assistant'
  const parts = mobileNativeChatRowParts(rowMessage, workRun)
  // Paced prose calls this from its own renders too, so the key must not depend on earlier calls.
  const proseRow = (
    block: Chat.NativeChatBlock,
    key: number,
    text: string,
    revealing = false,
    sourceOffset?: number
  ) => {
    const textKey = `${message.id}:text:${key}`
    const drawn =
      isUser && structuredActivityUi && Chat.isTextBlock(block)
        ? userProseText(message, groupPostText ?? text)
        : null
    const offset = isUser
      ? userBlockSourceOffset(message, groupPostText, text, drawn?.text ?? text, sourceOffset)
      : undefined
    return Chat.isSubagentGroupBlock(block) ? (
      <MobileNativeChatSubagentGroup
        key={`subagent-group:${block.groupId}`}
        block={block}
        fontScale={fontScale}
      />
    ) : isSystem ? null : drawn ? (
      <View key={textKey}>
        <Prose
          block={block}
          userMessage
          sourceOffset={offset}
          fontScale={fontScale}
          onLongPress={onLongPress}
          {...drawn}
        />
        <TextAttachmentActions
          text={text}
          pastedText={t('chat.textAttachmentPreview.pastedText', 'Pasted text')}
        />
      </View>
    ) : (
      <View key={key}>
        <Prose
          rowKey={textKey}
          block={block}
          userMessage={isUser}
          sourceOffset={offset}
          fontScale={fontScale}
          onLongPress={onLongPress}
          renderVisual={message.role === 'assistant' ? renderVisual : undefined}
          text={groupPostText ?? text}
          growing={block === growingBlock}
          revealing={revealing}
        />
      </View>
    )
  }
  const proseRows = (blocks: Chat.NativeChatBlock[]) => {
    const offsets = isUser ? userTextBlockOffsets(message, blocks) : undefined
    return blocks.map((block, index) =>
      proseRow(block, index, Chat.isTextBlock(block) ? block.text : '', false, offsets?.[index])
    )
  }
  return (
    <>
      {tookOver ? (
        <MobileNativeChatTookOverRow workspace={tookOver.workspace} fontScale={fontScale} />
      ) : null}
      {turnStatusAbove ? statusRow : null}
      <View style={[styles.row, isUser && styles.rowUser]} testID={mobileNativeChatRowId(rowId)}>
        <Marks.MobileNativeChatConnectorMarks
          message={message}
          tagged={!agentFrom}
          end={isUser}
          fontScale={fontScale}
        />
        <Content {...{ onLongPress, around }} style={bubbleStyle}>
          <View style={parts.lead ? (isUser ? styles.leadUser : styles.lead) : undefined}>
            {agentFrom ? (
              <MobileNativeChatAgentMessageCard
                message={message}
                from={agentFrom}
                fontScale={fontScale}
                attachments={proseRows(drawnProse.filter(Chat.isImageRefBlock))}
                onLongPress={onLongPress}
                status={showFull}
              />
            ) : (
              <>
                {isSystem ? (
                  <MobileNativeChatSystemLead
                    message={message}
                    blocks={drawnProse}
                    fontScale={fontScale}
                    onLongPress={onLongPress}
                  />
                ) : null}
                {isUser ? (
                  <>
                    {proseRows(drawnProse.filter(Chat.isImageRefBlock))}
                    <MobileNativeChatUserMessageFold
                      text={deriveNativeChatRowContent(message.blocks).markdown}
                      fontScale={fontScale}
                      open={userMessageOpen === true}
                      onToggle={() => onToggleUserMessage?.(message.id)}
                      recovery={recovery}
                      status={showFull}
                    >
                      {proseRows(drawnProse.filter((block) => !Chat.isImageRefBlock(block)))}
                    </MobileNativeChatUserMessageFold>
                  </>
                ) : (
                  <MobileNativeChatAnswerProse
                    rowKey={message.id}
                    blocks={drawnProse}
                    growingBlock={growingBlock}
                    paced={message.role === 'assistant'}
                    fontScale={fontScale}
                  >
                    {(block, index, shown) => proseRow(block, index, shown.text, shown.revealing)}
                  </MobileNativeChatAnswerProse>
                )}
                {showFull && !isUser ? showFull : null}
              </>
            )}
          </View>
          {turnStatusWithin ? <View style={styles.statusWithin}>{statusRow}</View> : null}
          {parts.lines ? (
            <View
              style={
                parts.lead && !(turnStatusWithin && statusRow)
                  ? { paddingTop: mobileNativeChatGap(parts.lead, 'line') }
                  : undefined
              }
            >
              {(isReasoning ? [] : backgroundTasks).map((task) => (
                <MobileNativeChatBackgroundTaskRun
                  key={task.taskId}
                  block={task}
                  fontScale={fontScale}
                />
              ))}
              {askRow}
              {showToolRun ? (
                <ToolRun
                  flat={turnExpanded === true && activeTurnIsWorking !== true}
                  blocks={tools}
                  disclosureId={runOwner ?? rowId}
                  asides={asides}
                  activeTurnIsWorking={structuredActivityUi ? activeTurnIsWorking : undefined}
                  trailing={trailingRun}
                  awaitingAnswer={askPending}
                  previousTodoWrite={previousTodoWrite}
                  previousUpdatePlan={previousUpdatePlan}
                  fontScale={fontScale}
                  viewedImages={mobileNativeChatViewedImages(viewedImages, {
                    fontScale,
                    onLongPress
                  })}
                />
              ) : null}
            </View>
          ) : null}
        </Content>
        {isUser ? (
          <Marks.MobileNativeChatUserMessageNotes message={message} fontScale={fontScale} />
        ) : null}
        {unsentNotice ? (
          <Text style={[styles.unsentNotice, chatMetaType(fontScale)]}>{unsentNotice}</Text>
        ) : null}
        {unsentNotice && unsentHostUpdate ? (
          <MobileNativeChatUnsentNoticeUpdate fontScale={fontScale} />
        ) : null}
        {beforeActions}
        {isChatTurn && !agentFrom ? (
          <MobileNativeChatMessageMeta
            message={message}
            rewindable={rewindable}
            screenReaderOnly={withoutMeta}
            effects={turnEffects}
            fontScale={fontScale}
          />
        ) : null}
      </View>
      {turnStatusAbove || turnStatusWithin ? null : statusRow}
    </>
  )
}

export const MobileNativeChatMessage = memo(MobileNativeChatMessageImpl)
