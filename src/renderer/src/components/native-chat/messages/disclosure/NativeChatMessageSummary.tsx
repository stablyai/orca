import { createContext, use, useMemo, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { stageBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { agentMessagePreviewLine } from '#shared/agent-session/view/messages/agent-message-preview-line'
import { isNativeChatOrcaCard } from '#shared/native-chat/native-chat-orca-card'
import {
  nativeChatAttachmentPaths,
  stripNativeChatAttachmentTokens
} from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import { nativeChatUserMessageFolds } from '#shared/native-chat/transcript/folding/native-chat-user-message-fold'
import { deriveNativeChatRowContent } from '#shared/native-chat/transcript/row-content/native-chat-row-content'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from '../../conversation/slots/native-chat-transcript-slots'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  useNativeChatViewState
} from '../../pane/ownership/native-chat-view-memory'
import { nativeChatMarkdownImageSources } from '../../markdown/native-chat-markdown-image-sources'
import { MAX_NATIVE_CHAT_DISCLOSURES } from './native-chat-disclosure-store'
import { NativeChatFindQueryContext } from '../../viewport/find/native-chat-find-query'

const NONE: ReadonlySet<string> = new Set()

export type NativeChatFoldSource = {
  slots: readonly NativeChatTranscriptSlot[]
  structuredAttachments: boolean
  collapseTurns?: () => void
}

function canSummarize(slot: NativeChatMessageSlot, attachments: boolean): boolean {
  if (!slot.drawsMessage || slot.receipt || slot.updates || slot.itemNotes || slot.needsYou) {
    return false
  }
  const { message } = slot
  const reply = message.role === 'assistant'
  const prompt = message.role === 'user' && !message.from && !message.automationRun
  if ((!reply && !prompt) || (reply && slot.activeTurnIsWorking && slot.trailingRun)) {
    return false
  }
  const { hasImages, markdown } = deriveNativeChatRowContent(message.blocks)
  const rich =
    hasImages ||
    (reply && nativeChatUserMessageFolds(markdown)) ||
    /^[ \t]{0,3}(?:`{3,}|~{3,})[ \t]*mermaid\b/im.test(markdown) ||
    (prompt && attachments && nativeChatAttachmentPaths(markdown).length > 0) ||
    ((markdown.includes('![') || markdown.includes('<img')) &&
      nativeChatMarkdownImageSources(message).length > 0)
  return rich && !isNativeChatOrcaCard(message)
}

type MessageFolds = {
  folded: ReadonlySet<string>
  expand: (id: string) => void
}

export const NativeChatMessageFoldsContext = createContext<MessageFolds | null>(null)

/** Snapshot only existing bodies. Newly arriving replies keep their normal presentation. */
export function useNativeChatMessageFolds(
  transcriptKey: string | undefined,
  source: NativeChatFoldSource | undefined
) {
  const [folded, setFolded] = useNativeChatViewState(
    `folded-messages:${transcriptKey}`,
    NONE,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  const rows = source && stageBesideStreamedText(source.slots)
  const attachments = source?.structuredAttachments ?? false
  const canCollapse = useMemo(
    () =>
      rows?.some(
        (slot) =>
          slot.kind === 'message' && !folded.has(slot.message.id) && canSummarize(slot, attachments)
      ),
    [rows, folded, attachments]
  )
  const context = useMemo(
    () => ({
      folded,
      expand: (id: string) =>
        setFolded((current) => {
          const next = new Set(current)
          next.delete(id)
          return next.size ? next : NONE
        })
    }),
    [folded, setFolded]
  )
  const collapseMessages = () => {
    // Bound the history kept beyond the loaded page without evicting any of this page.
    const ids = new Set([...folded].slice(-MAX_NATIVE_CHAT_DISCLOSURES))
    for (const slot of rows ?? []) {
      if (slot.kind === 'message' && canSummarize(slot, attachments)) {
        ids.add(slot.message.id)
      }
    }
    setFolded(ids)
  }
  return { context, collapseMessages: canCollapse ? collapseMessages : undefined }
}

export function NativeChatMessageSummary({
  messageId,
  text,
  children
}: {
  messageId: string
  text: string
  children: ReactNode
}): ReactNode {
  const folds = use(NativeChatMessageFoldsContext)
  const t = useTranslate()
  if (!folds?.folded.has(messageId) || use(NativeChatFindQueryContext)) {
    return children
  }
  const { line } = agentMessagePreviewLine(stripNativeChatAttachmentTokens(text))
  return (
    <Button
      type="button"
      variant="chat-tool"
      size="xs"
      className="max-w-full"
      data-native-chat-message-fold=""
      aria-expanded={false}
      onClick={() => folds.expand(messageId)}
    >
      <ChevronRight aria-hidden className="size-3.5" />
      {line && <span className="min-w-0 truncate text-sm text-chat-foreground">{line}</span>}
      <span data-native-chat-find-skip className="shrink-0">
        {t('components.native-chat.userMessage.showFull', 'Show full message')}
      </span>
    </Button>
  )
}
