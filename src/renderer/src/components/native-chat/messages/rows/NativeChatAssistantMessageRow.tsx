import { useContext } from 'react'
import { NativeChatInSubagentSheet } from '../../subagents/native-chat-subagent-sheet-context'
import { cn } from '@/lib/class-names'
import { quietBotAnswer } from '../../../../../../shared/bot-quiet-result'
import { useNativeChatBotAnswers } from './native-chat-bot-answer-context'
import { NativeChatBotFindUnfoldedContext } from '../../viewport/find/native-chat-find-query'
import { nativeChatAgentRowWords } from './native-chat-message-row-words'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import type { MessageRowProps } from './NativeChatMessageRow'
import { withLegacyNativeChatIdeasAsList } from '../../../../../../shared/native-chat/visuals/native-chat-visual-directive'
import { NativeChatPacedMarkdown } from '../../markdown/NativeChatPacedMarkdown'
import { NATIVE_CHAT_QUOTE_SOURCE_PROPS } from '../../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import { NativeChatToolRun } from '../../tools/runs/NativeChatToolRun'
import {
  NativeChatCodeBlock,
  NativeChatPlainCodeBlock
} from '../../markdown/code/NativeChatCodeBlock'
import { NATIVE_CHAT_ROW_LANDING_RING } from './native-chat-row-landing-ring'
import { NativeChatAgentControls } from '../actions/NativeChatAgentControls'
import { NativeChatImageAttachments } from '../../media/images/NativeChatImageAttachments'
import { NativeChatForkAction } from '../actions/NativeChatForkAction'
import { NativeChatRawLink } from '../diagnostics/NativeChatRawPanel'
import type { useNativeChatWorkRun } from '../../tools/runs/use-native-chat-work-run'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatGalleryMessageContext } from '../../media/images/gallery/native-chat-image-gallery-context'

function messageIsStreaming(
  message: NativeChatMessage,
  working: boolean | undefined,
  trailing: boolean | undefined
): boolean {
  return (
    message.role === 'assistant' &&
    working === true &&
    trailing === true &&
    message.blocks.at(-1)?.type === 'text'
  )
}

export function NativeChatAssistantMessageRow({
  props,
  content,
  run,
  rowRef,
  scrollToTop
}: {
  props: MessageRowProps
  content: ReturnType<typeof deriveNativeChatRowContent>
  run: ReturnType<typeof useNativeChatWorkRun>
  rowRef: React.RefObject<HTMLDivElement | null>
  scrollToTop: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const {
    message,
    activeTurnIsWorking,
    trailingRun,
    continuesTurn = false,
    endsResponse,
    latestResponse = true,
    runtimeContext,
    fork
  } = props
  const { prose, hasImages } = content
  const toolRun = toolRunProps(props, content, run)
  const isSystem = message.role === 'system'
  // The same words slot construction chooses the turn's action holder by; Copy needs them.
  const words = nativeChatAgentRowWords(message, t)
  const streaming = messageIsStreaming(message, activeTurnIsWorking, trailingRun)
  const inBotChat = useNativeChatBotAnswers()
  const unfoldedForFind = useContext(NativeChatBotFindUnfoldedContext)
  const quiet = quietBotAnswer(words, {
    botAnswer: inBotChat && message.role === 'assistant' && !unfoldedForFind,
    streaming,
    inAutomationTurn: props.inAutomationTurn === true,
    inActingTurn: props.inActingTurn === true
  })
  const shownWords = withLegacyNativeChatIdeasAsList(quiet.words)
  // Hide controls on system asides and the still-working frontier, where more content may arrive. In
  // a turn they belong to its holder, which may draw only images when folding hid its words.
  // A subagent's sheet is read-only history: its rows offer no turn actions.
  const inSheet = useContext(NativeChatInSubagentSheet)
  const showControls =
    !isSystem &&
    !inSheet &&
    (endsResponse ?? (words.length > 0 && !continuesTurn)) &&
    (words.length > 0 || hasImages) &&
    activeTurnIsWorking !== true

  return (
    <div
      ref={rowRef}
      // The context menu offers Copy message only where the row's controls offer Copy.
      data-native-chat-message-id={showControls && words.length > 0 ? message.id : undefined}
      data-native-chat-message-author={message.role === 'assistant' ? 'agent' : undefined}
      data-native-chat-message-tone={isSystem ? 'faint' : undefined}
      className={cn(
        'group relative max-w-full select-text text-sm leading-relaxed text-chat-foreground',
        NATIVE_CHAT_ROW_LANDING_RING,
        // While an earlier reply's actions show in the gap below, its ring takes them in too.
        showControls &&
          !latestResponse &&
          (fork?.pendingItemId === message.id
            ? 'can-hover:after:-bottom-4'
            : 'can-hover:hover:after:-bottom-4 can-hover:has-[:focus-visible]:after:-bottom-4'),
        isSystem && 'text-xs text-chat-foreground-faint'
      )}
    >
      <NativeChatImageAttachments
        blocks={prose}
        runtimeContext={runtimeContext}
        enablePreview={runtimeContext !== undefined}
      />
      {shownWords ? (
        <NativeChatPacedMarkdown
          rowKey={message.id}
          data-native-chat-find-entry={isSystem ? undefined : message.id}
          savedRevision={message.journalRevision}
          content={shownWords}
          variant="document"
          className="text-sm"
          renderCodeBlock={isSystem ? NativeChatPlainCodeBlock : NativeChatCodeBlock}
          linkifyFilePaths
          {...(isSystem ? {} : NATIVE_CHAT_QUOTE_SOURCE_PROPS)}
          visualMessageId={message.role === 'assistant' ? message.id : undefined}
          // Only the live turn’s prose frontier can be mid-sentence; structured rows have no per-row streaming flag.
          streaming={streaming}
        />
      ) : null}
      {quiet.nothingToReport ? (
        <p className="text-xs text-chat-foreground-faint">
          {t('bots.chat.nothingToReport', 'Nothing to report')}
        </p>
      ) : null}
      {/* Tool runs rebuild and reorder their images as reads finish. */}
      {toolRun ? (
        <NativeChatGalleryMessageContext value={null}>
          <NativeChatToolRun {...toolRun} />
        </NativeChatGalleryMessageContext>
      ) : null}
      {showControls ? (
        <NativeChatAgentControls
          markdown={words}
          messageId={message.role === 'assistant' ? message.id : undefined}
          timestamp={message.timestamp}
          onScrollToTop={scrollToTop}
          action={
            <>
              {fork ? <NativeChatForkAction itemId={message.id} fork={fork} /> : null}
              <NativeChatRawLink messageId={message.id} />
            </>
          }
          hoverStrip={!latestResponse}
          // Where a pointer hovers, an earlier reply's row takes no height: a 16px strip in the block
          // gap below, shown on hover or keyboard focus (or while its fork is pending). It spans the
          // row, so a pointer moving down from anywhere on the reply keeps it shown. Its 24px buttons
          // overhang the strip evenly, so while shown it sits above the next row, and their focus
          // rings draw inside them rather than over the reply's last line.
          className={cn(
            // Inline under the words it leaves a gap above, as the strip in the gap below already has.
            'mt-2 w-fit select-none',
            !latestResponse &&
              'can-hover:absolute can-hover:mt-0 can-hover:inset-x-0 can-hover:top-full can-hover:h-4 can-hover:w-auto can-hover:[&_button]:ring-inset group-hover:z-10 [.group:has(:focus-visible)_&]:z-10',
            !latestResponse &&
              (fork?.pendingItemId === message.id
                ? 'z-10'
                : 'transition-opacity can-hover:pointer-events-none can-hover:opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 [.group:has(:focus-visible)_&]:pointer-events-auto [.group:has(:focus-visible)_&]:opacity-100')
          )}
        />
      ) : null}
    </div>
  )
}

function toolRunProps(
  props: MessageRowProps,
  content: ReturnType<typeof deriveNativeChatRowContent>,
  run: ReturnType<typeof useNativeChatWorkRun>
): React.ComponentProps<typeof NativeChatToolRun> | null {
  if (
    !run &&
    content.tools.length === 0 &&
    content.subagentGroups.length === 0 &&
    content.backgroundTasks.length === 0
  ) {
    return null
  }
  return {
    blocks: run?.blocks ?? content.tools,
    previousTodoWrite: props.previousTodoWrite,
    previousUpdatePlan: props.previousUpdatePlan,
    revealedDiff: run ? run.revealedDiff : props.revealedDiff,
    onRevealDiff: props.onScrollMessageToTop,
    subagentGroups: content.subagentGroups,
    onOpenSubagent: props.onOpenSubagent,
    backgroundTasks: content.backgroundTasks,
    followsProse: content.markdown.length > 0 || content.hasImages,
    expandSignal: props.expandSignal,
    activeTurnIsWorking: props.activeTurnIsWorking,
    trailing: props.trailingRun,
    disclosureId: props.message.id,
    asides: run?.asides,
    runtimeContext: props.runtimeContext
  }
}
