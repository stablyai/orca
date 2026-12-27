import { createContext, useContext } from 'react'
import { ImagePlus, Paperclip } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatUploadPendingDisc } from '../../files/NativeChatUploadProgressRing'

export type NativeChatFileDropHint = {
  scope?: string
  kind: 'file' | 'inline' | 'image' | 'preparing'
  count: number
}

export const NativeChatFileDropHintContext = createContext<NativeChatFileDropHint | null>(null)

export function useNativeChatFileDropHint(scope: string): NativeChatFileDropHint | null {
  const hint = useContext(NativeChatFileDropHintContext)
  return hint?.scope === scope ? hint : null
}

export function NativeChatImageDropSlot({
  hint,
  compact
}: {
  hint: NativeChatFileDropHint
  compact: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const preparing = hint.kind === 'preparing'
  return (
    <div
      data-native-chat-drop-overlay="true"
      className="pointer-events-none flex max-w-full items-center gap-3 motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-95"
    >
      <span className="relative flex size-14 shrink-0 items-center justify-center rounded-md border border-dashed border-theme-accent bg-theme-accent/10">
        {preparing ? (
          <NativeChatUploadPendingDisc />
        ) : (
          <ImagePlus className="size-5 text-chat-foreground-strong" />
        )}
        {hint.count > 1 && (
          <span className="absolute -end-1 -top-1 rounded-full border bg-popover px-1 text-3xs font-medium text-popover-foreground">
            +{hint.count}
          </span>
        )}
      </span>
      {!compact && !preparing && (
        <span className="line-clamp-2 text-xs text-chat-foreground">
          {t('components.native-chat.drop.title', 'Drop to attach to this chat')}
        </span>
      )}
    </div>
  )
}

export function NativeChatPaneFileDropOverlay({
  queuedMessage
}: {
  queuedMessage?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = queuedMessage
    ? t('components.native-chat.drop.messageTitle', 'Drop to attach to this message')
    : t('components.native-chat.drop.title', 'Drop to attach to this chat')
  return (
    <div
      data-native-chat-drop-overlay="true"
      role="status"
      className="pointer-events-none absolute inset-x-3 top-4 z-30 flex justify-center motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1"
    >
      <div className="flex items-center gap-2 rounded-full border bg-popover px-3 py-2 text-center text-xs font-medium text-popover-foreground shadow-floating">
        <Paperclip className="size-4 shrink-0" />
        {label}
        <span className="sr-only">
          {t(
            'components.native-chat.drop.subtitle',
            'Files are added to your message as paths the agent can read.'
          )}
        </span>
      </div>
    </div>
  )
}
