import { NATIVE_CHAT_IMAGE_OPERATION_PRESENTATION } from '#shared/native-chat/transcript/images/native-chat-generated-image'
import { useContext, useMemo } from 'react'
import { modThemeLook } from '../../mod-panes/theme/mod-theme-rules'
import { NativeChatModSite, modSiteText } from '../../mod-panes/NativeChatModSite'
import { NativeChatInSubagentSheet } from '../../subagents/native-chat-subagent-sheet-context'
import { cn } from '@/lib/class-names'
import { quietBotAnswer } from '../../../../../../shared/bot-quiet-result'
import { useNativeChatBotAnswers } from './native-chat-bot-answer-context'
import { NativeChatBotFindUnfoldedContext } from '../../viewport/find/native-chat-find-query'
import {
  nativeChatAgentRowWords,
  nativeChatNothingToReportLabel
} from './native-chat-message-row-words'
import { isNativeChatNarration } from '#shared/native-chat/transcript/row-content/native-chat-narration'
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
  rowRef
}: {
  props: MessageRowProps
  content: ReturnType<typeof deriveNativeChatRowContent>
  run: ReturnType<typeof useNativeChatWorkRun>
  rowRef: React.RefObject<HTMLDivElement | null>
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
  const isNarration = isNativeChatNarration(message)
  // The same words slot construction chooses the turn's action holder by; Copy needs them.
  const words = nativeChatAgentRowWords(message, t)
  const streaming = messageIsStreaming(message, activeTurnIsWorking, trailingRun)
  const inBotChat = useNativeChatBotAnswers()
  const unfoldedForFind = useContext(NativeChatBotFindUnfoldedContext)
  const quiet =
    message.role === 'assistant' && !props.quietTurnFound
      ? quietBotAnswer(words, {
          botAnswer: inBotChat && !unfoldedForFind,
          streaming,
          inAutomationTurn: props.inAutomationTurn === true,
          inActingTurn: props.inActingTurn === true
        })
      : { quiet: false, words, nothingToReport: false }
  const viewed =
    hasImages &&
    prose[0]?.type === 'text' &&
    prose[0].presentation === NATIVE_CHAT_IMAGE_OPERATION_PRESENTATION &&
    prose.slice(1).every((block) => block.type === 'image-ref')
  const shownWords = viewed ? '' : withLegacyNativeChatIdeasAsList(quiet.words)
  // Words still arriving are Orca's to draw: asking mods per chunk would redraw the row each time.
  const modProps = useMemo(
    () =>
      message.role === 'assistant' && !streaming && shownWords
        ? { text: shownWords, isFirstOfReply: true }
        : null,
    [message.role, shownWords, streaming]
  )
  // Hide controls on system asides and the still-working frontier, where more content may arrive. In
  // a turn they belong to its holder, which may draw only images when folding hid its words.
  // A subagent's sheet is read-only history: its rows offer no turn actions.
  const inSheet = useContext(NativeChatInSubagentSheet)
  const showControls =
    !isSystem &&
    !isNarration &&
    !inSheet &&
    (endsResponse ?? (words.length > 0 && !continuesTurn)) &&
    (words.length > 0 || hasImages) &&
    activeTurnIsWorking !== true

  return (
    <div
      ref={rowRef}
      // The context menu offers Copy message only where the row's controls offer Copy.
      data-native-chat-message-id={showControls && words.length > 0 ? message.id : undefined}
      data-native-chat-message-author={
        message.role === 'assistant' || isNarration ? 'agent' : undefined
      }
      data-native-chat-message-tone={isSystem ? 'faint' : undefined}
      className={cn(
        'group relative max-w-full select-text text-sm leading-relaxed text-chat-foreground',
        NATIVE_CHAT_ROW_LANDING_RING,
        isSystem && 'text-xs text-chat-foreground-faint'
      )}
    >
      <NativeChatImageAttachments
        blocks={prose}
        viewed={viewed}
        runtimeContext={runtimeContext}
        enablePreview={runtimeContext !== undefined}
      />
      {shownWords ? (
        <NativeChatModSite component="AssistantMessage" instanceId={message.id} props={modProps}>
          {(props) => (
            <NativeChatPacedMarkdown
              rowKey={message.id}
              data-native-chat-find-entry={isSystem ? undefined : message.id}
              data-native-chat-look={isSystem ? undefined : 'reply'}
              data-native-chat-look-turn={isSystem ? undefined : modThemeLook(message.id)}
              savedRevision={message.journalRevision}
              content={modSiteText(props, shownWords)}
              variant="document"
              className="text-sm"
              renderCodeBlock={isSystem ? NativeChatPlainCodeBlock : NativeChatCodeBlock}
              linkifyFilePaths
              {...(isSystem ? {} : NATIVE_CHAT_QUOTE_SOURCE_PROPS)}
              visualMessageId={message.role === 'assistant' ? message.id : undefined}
              // Only the live turn’s prose frontier can be mid-sentence; structured rows have no per-row streaming flag.
              streaming={streaming}
            />
          )}
        </NativeChatModSite>
      ) : null}
      {quiet.nothingToReport ? (
        <p className="text-sm leading-(--chat-prose-line-height) text-chat-foreground-faint">
          {nativeChatNothingToReportLabel(t)}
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
          markdown={quiet.quiet ? nativeChatNothingToReportLabel(t) : words}
          messageId={message.role === 'assistant' ? message.id : undefined}
          timestamp={message.timestamp}
          onScrollToTop={() => {
            if (rowRef.current) {
              props.onScrollMessageToTop(rowRef.current)
            }
          }}
          action={fork ? <NativeChatForkAction itemId={message.id} fork={fork} /> : null}
          className={cn(
            'mt-3.5 w-fit select-none',
            !latestResponse &&
              fork?.pendingItemId !== message.id &&
              'transition-opacity can-hover:pointer-events-none can-hover:opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 [.group:has(:focus-visible)_&]:pointer-events-auto [.group:has(:focus-visible)_&]:opacity-100'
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
