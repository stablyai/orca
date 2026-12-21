// Inline HTML visuals for Bot Item descriptions and bot/agent comments: prefers committed
// chat-attachment store files matching `directive.file` via `agentSessionAttachment.readTextChunk`,
// and falls back to `item.chat.id` (`!item.chat.gone`) via `agentSession.readVisual`.
// Collapsed/clamped views render a compact clickable title placeholder without mounting an iframe.

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef
} from 'react'
import type { ExtraProps } from 'react-markdown'
import { BarChart3, SquareArrowOutUpRight } from 'lucide-react'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER,
  NATIVE_CHAT_VISUAL_TITLE_MAX_LENGTH,
  isNativeChatVisualFileName
} from '../../../../../shared/native-chat/visuals/native-chat-visual-directive'
import { resolveNativeChatVisualAttachmentPath } from '../../../../../shared/native-chat/visuals/native-chat-visual-attachment'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import { observeTranscriptVisibility } from '../../native-chat/media/images/native-chat-image-visibility'
import { handleChatAttachmentClick } from '../../native-chat/media/text/native-chat-attachment-click'
import { NativeChatAttachmentOpener } from '../../native-chat/media/text/NativeChatTextAttachments'
import { useNativeChatLinkClick } from '../../native-chat/links/actions/native-chat-link-click-context'
import {
  NativeChatInlineVisual,
  NativeChatVisualUnavailable
} from '../../native-chat/media/visuals/NativeChatInlineVisual'
import {
  NATIVE_CHAT_VISUAL_RESERVED_HEIGHT,
  NativeChatVisualFrame
} from '../../native-chat/media/visuals/NativeChatVisualFrame'
import {
  NATIVE_CHAT_VISUAL_PLACEHOLDER_PROPERTIES,
  nativeChatVisualRemarkPlugins
} from '../../native-chat/media/visuals/native-chat-visual-markdown-syntax'
import { NativeChatForwardedGestureContext } from '../../native-chat/viewport/scroll/native-chat-reader-scroll-input'
import {
  hasCachedBotItemAttachment,
  useBotItemAttachmentVisualDocument
} from './use-bot-item-attachment-visual'

export type BotItemVisualHost = {
  target: RuntimeClientTarget
  worktreeId: string
  /** Fallback chat session id when `!item.chat.gone`, else null. */
  sessionId: string | null
}

export type BotItemVisualSource = BotItemVisualHost & {
  /** Committed chat-attachment store paths attached to this comment or description. */
  files: readonly string[]
}

export type BotItemVisualRenderMode =
  | { mode: 'expanded'; source: BotItemVisualSource }
  | { mode: 'collapsed'; onExpand?: () => void }

export const BotItemVisualHostContext = createContext<BotItemVisualHost | null>(null)

export function useBotItemVisualHost(): BotItemVisualHost | null {
  return useContext(BotItemVisualHostContext)
}

export function BotItemVisualHostProvider({
  runtimeContext,
  item,
  children
}: {
  runtimeContext: { target: RuntimeClientTarget; worktreeId?: string | null } | null | undefined
  item: Pick<BotItem, 'chat'>
  children: React.ReactNode
}): React.JSX.Element {
  const host = useMemo<BotItemVisualHost | null>(
    () =>
      runtimeContext?.worktreeId
        ? {
            target: runtimeContext.target,
            worktreeId: runtimeContext.worktreeId,
            sessionId: item.chat.gone ? null : item.chat.id
          }
        : null,
    [item.chat.gone, item.chat.id, runtimeContext]
  )
  return <BotItemVisualHostContext value={host}>{children}</BotItemVisualHostContext>
}

function BotItemAttachmentVisual({
  target,
  path,
  title
}: {
  target: RuntimeClientTarget
  path: string
  title: string
}): React.JSX.Element {
  const t = useTranslate()
  const boxRef = useRef<HTMLDivElement | null>(null)
  const onLinkClick = useNativeChatLinkClick()
  const openAttachment = useContext(NativeChatAttachmentOpener)
  const forwardGesture = useContext(NativeChatForwardedGestureContext)
  const [near, setNear] = useState(() => hasCachedBotItemAttachment(target, path))
  const [retired, setRetired] = useState(false)
  const state = useBotItemAttachmentVisualDocument(target, path, near)

  useEffect(() => {
    const element = boxRef.current
    if (!element || near) {
      return
    }
    return observeTranscriptVisibility(element, (visible) => {
      if (visible) {
        setNear(true)
      }
    })
  }, [near])

  if (retired || state.status === 'unavailable') {
    return <NativeChatVisualUnavailable />
  }

  const openLabel = t('components.native-chat.visualOpenInNewTab', 'Open in new tab')
  const openPreview =
    openAttachment && openAttachment.canOpen(path) ? () => openAttachment.open(path) : null
  const canOpen = Boolean(onLinkClick || openPreview)

  return (
    <div ref={boxRef} className="group/visual my-3 last:mb-0">
      {state.status === 'ready' && near ? (
        <>
          {canOpen ? (
            <div className="flex items-center justify-end gap-1 pb-1 transition-opacity can-hover:opacity-0 group-hover/visual:opacity-100 focus-within:opacity-100">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="outline"
                    size="icon-xs"
                    aria-label={openLabel}
                    onClick={(event) => {
                      handleChatAttachmentClick(event, {
                        path: state.document.path,
                        onLinkClick,
                        openPreview
                      })
                    }}
                  >
                    <SquareArrowOutUpRight />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {openLabel}
                </TooltipContent>
              </Tooltip>
            </div>
          ) : null}
          <NativeChatVisualFrame
            document={state.document}
            title={title}
            themeScope={boxRef}
            onRetired={() => setRetired(true)}
            onReaderGesture={forwardGesture ?? undefined}
          />
        </>
      ) : (
        <div
          role="status"
          aria-label={t('components.native-chat.visualLoading', 'Loading visualization')}
          className="w-full rounded-md bg-muted/30"
          style={{ height: NATIVE_CHAT_VISUAL_RESERVED_HEIGHT }}
        />
      )}
    </div>
  )
}

function BotItemInlineVisual({
  source,
  file,
  title
}: {
  source: BotItemVisualSource
  file: string
  title: string | null
}): React.JSX.Element {
  const attachmentPath = resolveNativeChatVisualAttachmentPath(source.files, file)
  if (attachmentPath !== null) {
    return (
      <BotItemAttachmentVisual target={source.target} path={attachmentPath} title={title ?? file} />
    )
  }
  if (source.sessionId !== null) {
    return (
      <NativeChatInlineVisual
        owner={{
          target: source.target,
          sessionId: source.sessionId,
          worktreeId: source.worktreeId
        }}
        file={file}
        title={title}
      />
    )
  }
  return <NativeChatVisualUnavailable />
}

function BotItemCollapsedVisualPlaceholder({
  label,
  onExpand
}: {
  label: string
  onExpand?: () => void
}): React.JSX.Element {
  if (!onExpand) {
    return (
      <span
        data-bot-item-visual-placeholder=""
        className="inline-flex max-w-full items-center gap-1.5 text-[13px] leading-[19px] text-muted-foreground"
      >
        <BarChart3 aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">{label}</span>
      </span>
    )
  }
  return (
    <button
      type="button"
      data-bot-item-visual-placeholder=""
      onClick={onExpand}
      className="my-0.5 inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-sm border border-border/60 bg-muted/40 px-2 py-0.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <BarChart3 aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate">{label}</span>
    </button>
  )
}

type DivProps = ComponentPropsWithoutRef<'div'> & ExtraProps

function placeholderAttributes(props: DivProps): {
  nonce: unknown
  file: unknown
  title: unknown
} {
  return {
    nonce: 'data-orca-visual' in props ? props['data-orca-visual'] : undefined,
    file: 'data-orca-visual-file' in props ? props['data-orca-visual-file'] : undefined,
    title: 'data-orca-visual-title' in props ? props['data-orca-visual-title'] : undefined
  }
}

function newNonce(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function createBotItemVisualExtension(
  visuals: BotItemVisualRenderMode,
  nonce: string
): CommentMarkdownExtension {
  function BotItemVisualPlaceholder({ node: _node, ...props }: DivProps): React.JSX.Element {
    const { nonce: placeholderNonce, file, title } = placeholderAttributes(props)
    if (
      placeholderNonce !== nonce ||
      typeof file !== 'string' ||
      !isNativeChatVisualFileName(file) ||
      (title !== undefined &&
        (typeof title !== 'string' || title.length > NATIVE_CHAT_VISUAL_TITLE_MAX_LENGTH))
    ) {
      return <div {...props} />
    }
    const normalizedTitle = typeof title === 'string' && title.length > 0 ? title : null
    if (visuals.mode === 'collapsed') {
      return (
        <BotItemCollapsedVisualPlaceholder
          label={normalizedTitle ?? file}
          onExpand={visuals.onExpand}
        />
      )
    }
    return <BotItemInlineVisual source={visuals.source} file={file} title={normalizedTitle} />
  }
  return {
    remarkPlugins: nativeChatVisualRemarkPlugins(nonce),
    extraFlowSyntaxMarkers: [NATIVE_CHAT_VISUAL_DIRECTIVE_MARKER],
    sanitizeAttributes: { div: [...NATIVE_CHAT_VISUAL_PLACEHOLDER_PROPERTIES] },
    components: { div: BotItemVisualPlaceholder }
  }
}

/** Stable Markdown extension for Bot Item inline visuals (expanded frames or collapsed title placeholders). */
export function useBotItemVisualMarkdownExtension(
  visuals: BotItemVisualRenderMode | undefined
): CommentMarkdownExtension | undefined {
  const [nonce] = useState(newNonce)
  return useMemo(
    () => (visuals ? createBotItemVisualExtension(visuals, nonce) : undefined),
    [nonce, visuals]
  )
}
