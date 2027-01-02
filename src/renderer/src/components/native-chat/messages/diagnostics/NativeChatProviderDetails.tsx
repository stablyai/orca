import { ChevronRight } from 'lucide-react'
import { cn } from '../../../../lib/class-names'
import { useTranslate, type Translate } from '../../../../i18n/use-translate'
import type { NativeChatBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatProviderFrameSummary } from '../../../../../../shared/native-chat/transcript/notices/native-chat-provider-frame-summary'
import { hostCopyStatusRowText } from '../../../../lib/host-copy/host-copy-text'
import { nativeChatTimelineRevealClass } from '../events/native-chat-timeline-row'

export type NativeChatDetailsParts = { body: string; trail?: React.ReactNode }

/** What a row keeps behind Details: its own detail, then the provider's frame. */
export function nativeChatProviderDetails(
  block: NativeChatBlock,
  detail: string | undefined,
  t: Translate
): NativeChatDetailsParts | null {
  const frame = block.type === 'text' ? block.providerFrame : undefined
  if (!frame && !detail) {
    return null
  }
  const head = frame ? `${frame.payload.head}${frame.payload.truncated ? '\n…' : ''}` : undefined
  return {
    body: [detail, head].filter(Boolean).join('\n\n'),
    trail: frame?.payload.truncated ? (
      <span>
        ·{' '}
        {t('components.native-chat.providerFrame.byteCount', '{{count}} bytes', {
          count: frame.payload.byteLength,
          defaultValue_one: '{{count}} byte'
        })}
      </span>
    ) : null
  }
}

export function ProviderFrameRow({
  block,
  summary,
  detail,
  showProvider = true,
  revealChevronOnHover = false,
  summaryClassName,
  bodyClassName,
  open,
  onOpenChange
}: {
  block: NativeChatBlock
  summary?: string
  detail?: string
  showProvider?: boolean
  revealChevronOnHover?: boolean
  summaryClassName?: string
  bodyClassName?: string
} & DisclosureOpenProps): React.JSX.Element | null {
  const t = useTranslate()
  const parts = nativeChatProviderDetails(block, detail, t)
  if (block.type !== 'text' || !parts) {
    return null
  }
  const frame = block.providerFrame
  return (
    <NativeChatDetailsDisclosure
      open={open}
      onOpenChange={onOpenChange}
      revealChevronOnHover={revealChevronOnHover}
      summaryClassName={summaryClassName}
      bodyClassName={bodyClassName}
      lead={
        showProvider && frame ? (
          <span className="font-medium text-chat-foreground-strong">{frame.provider}</span>
        ) : null
      }
      summary={summary ?? hostCopyStatusRowText(block, t) ?? nativeChatProviderFrameSummary(block)}
      trail={parts.trail}
    >
      {parts.body}
    </NativeChatDetailsDisclosure>
  )
}

type DisclosureOpenProps = {
  /** Controlled open state; uncontrolled (starts collapsed) when omitted. */
  open?: boolean
  onOpenChange?: (open: boolean, details: HTMLDetailsElement) => void
}

/** The monospace text behind Details. */
export function NativeChatDetailsBody({
  className,
  children
}: {
  className?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <pre
      data-native-chat-code-content
      className={cn(
        'scrollbar-sleek max-h-64 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-muted p-2 font-mono text-chat-code text-foreground',
        className
      )}
    >
      {children}
    </pre>
  )
}

/** A collapsed monospace body, for provider frames and the diagnostics behind a failure. */
export function NativeChatDetailsDisclosure({
  summary,
  lead,
  trail,
  revealChevronOnHover = false,
  summaryClassName,
  bodyClassName,
  open,
  onOpenChange,
  children
}: {
  summary: string
  lead?: React.ReactNode
  trail?: React.ReactNode
  /** Hide the chevron until hover/focus when rendered as a full-width chat timeline row. */
  revealChevronOnHover?: boolean
  summaryClassName?: string
  bodyClassName?: string
  children: React.ReactNode
} & DisclosureOpenProps): React.JSX.Element {
  return (
    <details
      className={cn(
        'group text-xs text-chat-foreground-faint',
        revealChevronOnHover && 'group/timeline-row'
      )}
      open={open}
      onToggle={
        onOpenChange
          ? (event) => onOpenChange(event.currentTarget.open, event.currentTarget)
          : undefined
      }
    >
      <summary
        className={cn(
          'flex cursor-pointer list-none items-center gap-2 rounded-md px-2 py-1 font-mono hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden',
          summaryClassName
        )}
      >
        {lead}
        <span className="min-w-0 truncate">{summary}</span>
        {trail}
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none group-open:rotate-90',
            nativeChatTimelineRevealClass(false, revealChevronOnHover)
          )}
        />
      </summary>
      <NativeChatDetailsBody className={cn('mt-1', bodyClassName)}>
        {children}
      </NativeChatDetailsBody>
    </details>
  )
}
