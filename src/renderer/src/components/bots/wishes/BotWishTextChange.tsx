// The part of the bot's soul or memory a wish would change, as its History shows one; unchanged lines in
// between folded.
import { useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  botChangedRows,
  botWishTextChangeRows,
  type BotWishTextChangeLine
} from '#shared/bots/wishes/bot-wish-text-change'
import { BotChangedLines } from './BotChangedLines'

function Hidden({ lines }: { lines: BotWishTextChangeLine[] }): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  return open ? (
    <BotChangedLines rows={lines.flatMap(botChangedRows)} />
  ) : (
    <button
      type="button"
      className="mx-2 my-1 block rounded-sm text-left text-xs text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
      onClick={() => setOpen(true)}
    >
      {t('bots.wish.unchangedLines', 'Show {{count}} unchanged lines', {
        count: lines.length
      })}
    </button>
  )
}

export function BotWishTextChange({
  caption,
  lines
}: {
  caption: string
  lines: readonly BotWishTextChangeLine[]
}): React.JSX.Element {
  const rows = useMemo(() => botWishTextChangeRows(lines), [lines])
  return (
    <figure className="px-1 py-2.5">
      <figcaption className="mb-1 px-2 text-xs text-muted-foreground">{caption}</figcaption>
      {rows.map((row, index) =>
        'hidden' in row ? (
          // oxlint-disable-next-line react-doctor/no-array-index-as-key -- a line and its words have no identity but their place.
          <Hidden key={index} lines={row.hidden} />
        ) : (
          // oxlint-disable-next-line react-doctor/no-array-index-as-key -- a line and its words have no identity but their place.
          <BotChangedLines key={index} rows={botChangedRows(row)} />
        )
      )}
    </figure>
  )
}
