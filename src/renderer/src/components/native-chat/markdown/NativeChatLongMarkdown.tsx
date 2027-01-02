import { memo, useEffect, useMemo, useState, type ComponentProps } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { splitLongMarkdown } from '../../../../../shared/native-chat/transcript/long-markdown-chunks'
import { NativeChatMarkdown } from './NativeChatMarkdown'
import { NativeChatPacedMarkdown } from './NativeChatPacedMarkdown'

/** A finished message longer than this shows its first piece; the rest renders on request. */
export const NATIVE_CHAT_LONG_MESSAGE_CHARS = 100_000
/** Each piece renders in one go, so this bounds how long one blocks the window. */
const PIECE_CHARS = 20_000

const Piece = memo(NativeChatMarkdown)

function formatSize(chars: number): string {
  return chars >= 1_000_000
    ? `${(chars / 1_000_000).toFixed(1)} MB`
    : `${Math.round(chars / 1_000)} KB`
}

/** Markdown of a message row that, past the size above and once finished, shows its first piece
 *  and a Show full message control; showing it adds a piece per task instead of all at once. */
export function NativeChatLongMarkdown(
  props: ComponentProps<typeof NativeChatPacedMarkdown>
): React.JSX.Element {
  const { content, streaming, rowKey, savedRevision: _savedRevision, ...pieceProps } = props
  const long = !streaming && content.length > NATIVE_CHAT_LONG_MESSAGE_CHARS
  // Each piece is keyed by where it starts in the message.
  const pieces = useMemo(() => {
    if (!long) {
      return null
    }
    let start = 0
    return splitLongMarkdown(content, PIECE_CHARS).map((text) => {
      const piece = { start, text }
      start += text.length
      return piece
    })
  }, [long, content])
  if (!pieces || pieces.length < 2) {
    return <NativeChatPacedMarkdown {...props} />
  }
  return (
    <LongMarkdownPieces
      key={rowKey}
      rowKey={rowKey}
      pieces={pieces}
      total={content.length}
      pieceProps={pieceProps}
    />
  )
}

function LongMarkdownPieces({
  rowKey,
  pieces,
  total,
  pieceProps
}: {
  rowKey: string
  pieces: { start: number; text: string }[]
  total: number
  pieceProps: Omit<ComponentProps<typeof NativeChatMarkdown>, 'content' | 'rowKey'>
}): React.JSX.Element {
  const t = useTranslate()
  // How many pieces are drawn; 1 while folded.
  const [shown, setShown] = useState(1)
  const [unfolded, setUnfolded] = useState(false)
  const count = Math.min(shown, pieces.length)
  useEffect(() => {
    if (!unfolded || count >= pieces.length) {
      return
    }
    // One piece per task, so input and painting run between pieces.
    const timer = setTimeout(() => setShown((value) => value + 1), 0)
    return () => clearTimeout(timer)
  }, [unfolded, count, pieces.length])
  return (
    <div data-native-chat-fold={unfolded ? 'open' : 'folded'}>
      {pieces.slice(0, count).map((piece) => (
        <Piece
          key={piece.start}
          {...pieceProps}
          {...(piece.start > 0 ? { 'data-native-chat-find-entry': undefined } : {})}
          rowKey={`${rowKey}:${piece.start}`}
          content={piece.text}
          streaming={false}
        />
      ))}
      {unfolded ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-2"
          onClick={() => setUnfolded(true)}
        >
          <ChevronDown />
          {t('components.native-chat.longMessage.showFull', 'Show full message ({{size}})', {
            size: formatSize(total)
          })}
        </Button>
      )}
    </div>
  )
}
