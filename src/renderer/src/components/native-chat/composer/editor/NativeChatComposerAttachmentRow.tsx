import { cn } from '@/lib/class-names'
import type { NativeChatFileDropHint } from '../../attachments/intake/NativeChatFileDropHint'
import { NativeChatImageDropSlot } from '../../attachments/intake/NativeChatFileDropHint'

export function NativeChatComposerAttachmentRow({
  children,
  hasImages,
  hint
}: {
  children: React.ReactNode
  hasImages: boolean
  hint: NativeChatFileDropHint | null
}): React.JSX.Element {
  const slot = hint?.kind === 'image' || hint?.kind === 'preparing' ? hint : null
  const visible = hasImages || slot !== null
  return (
    <div
      data-native-chat-composer-attachments={visible ? '' : undefined}
      className={cn(
        'relative flex w-full flex-wrap content-start gap-2 px-1',
        visible && 'mb-2 pt-1.5',
        !hasImages && [
          'overflow-hidden motion-safe:transition-[height,margin,padding] motion-safe:duration-150 motion-safe:ease-out',
          slot ? 'h-15.5' : 'h-0'
        ]
      )}
    >
      {children}
      {slot && <NativeChatImageDropSlot hint={slot} compact={hasImages} />}
    </div>
  )
}
