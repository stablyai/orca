import type { ReactNode } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { NativeChatDividerRow } from '../../NativeChatDividerRow'
import type { NativeChatNoticeLook } from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'

/** An automatic account switch across the transcript: shimmering while Orca switches, then where
 *  the chat moved, in the same place. `wrap` puts the label inside a hover target. */
export function NativeChatAutomaticSwitchDivider({
  label,
  running = false,
  wrap
}: {
  label: string
  running?: boolean
  wrap?: (content: ReactNode) => ReactNode
}): React.JSX.Element {
  const content = (
    <>
      <ArrowLeftRight aria-hidden className="size-3 shrink-0" />
      <span
        className={cn(
          'min-w-0 text-pretty break-words text-center',
          running && 'shimmer motion-reduce:animate-none'
        )}
      >
        {label}
      </span>
    </>
  )
  return <NativeChatDividerRow label={label}>{wrap ? wrap(content) : content}</NativeChatDividerRow>
}

export function NativeChatAutomaticSwitchRow({
  look
}: {
  look: Extract<NativeChatNoticeLook, { kind: 'automatic-switch' }>
}): React.JSX.Element {
  const t = useTranslate()
  const label =
    look.from === undefined
      ? t('components.native-chat.notices.automaticSwitchMoved', 'Moved to {{account}}', {
          account: look.to
        })
      : t(
          'components.native-chat.notices.automaticSwitchOnwardMoved',
          "{{from}} isn't signed in. Switched to {{to}}",
          { from: look.from, to: look.to }
        )
  return <NativeChatAutomaticSwitchDivider label={label} />
}
