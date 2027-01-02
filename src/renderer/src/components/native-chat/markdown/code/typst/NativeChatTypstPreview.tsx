import { useTranslate } from '@/i18n/use-translate'
import type { TypstDrawing } from './typst-document'

export function NativeChatTypstPreview({ drawing }: { drawing: TypstDrawing }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      data-native-chat-typst-drawing
      // Padded in em, so a new text size resizes the block, which is what redraws it.
      className="scrollbar-sleek overflow-x-auto px-3 pt-0.5 pb-[0.9em]"
    >
      {/* An image, so nothing in the drawing can run, load or be clicked. */}
      <img
        src={drawing.src}
        width={drawing.width}
        height={drawing.height}
        alt={t('components.native-chat.typstDrawing', 'Typst drawing')}
        draggable={false}
        className="h-auto max-w-full"
      />
    </div>
  )
}

export function NativeChatTypstFailure({ reason }: { reason: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <p data-native-chat-find-skip className="px-3.5 pb-1 text-xs text-chat-foreground-faint">
      {t('components.native-chat.typstFailed', "Couldn't draw this: {{reason}}", { reason })}
    </p>
  )
}
