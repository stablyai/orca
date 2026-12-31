// The part of the bot's soul or memory a wish would change, set apart from the bot's own words: what goes
// in the diffs' red, struck out; what comes in their green, underlined; unchanged lines in between folded.
import { useMemo, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  botWishTextChangeRows,
  type BotWishTextChangeLine
} from '#shared/bots/wishes/bot-wish-text-change'

// The chat diffs' two inks, mixed toward the foreground so each clears text contrast.
const PART = {
  same: undefined,
  old: 'text-[color-mix(in_srgb,var(--diff-removed)_70%,var(--foreground))]',
  new: 'text-[color-mix(in_srgb,var(--diff-added)_70%,var(--foreground))] [del+&]:ml-1'
} as const
const TAG = { same: 'span', old: 'del', new: 'ins' } as const

function Line({ line }: { line: BotWishTextChangeLine }): React.JSX.Element {
  return (
    <p className={line.changed || line.parts.some((part) => part.text) ? undefined : 'h-2'}>
      {line.parts.map(({ kind, text }, index) => {
        const Tag = TAG[kind]
        return (
          // oxlint-disable-next-line react-doctor/no-array-index-as-key -- a line and its words have no identity but their place.
          <Tag key={index} className={PART[kind]}>
            {/* An empty line that goes or comes. */}
            {text || (kind === 'same' ? '' : '↵')}
          </Tag>
        )
      })}
    </p>
  )
}

function Hidden({ lines }: { lines: BotWishTextChangeLine[] }): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  return open ? (
    <>
      {lines.map((line, index) => (
        // oxlint-disable-next-line react-doctor/no-array-index-as-key -- a line and its words have no identity but their place.
        <Line key={index} line={line} />
      ))}
    </>
  ) : (
    <button
      type="button"
      className="my-1 block rounded-sm text-left text-xs text-muted-foreground outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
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
    <figure className="px-3 py-2.5">
      <figcaption className="mb-1 text-xs text-muted-foreground">{caption}</figcaption>
      <div className="text-[13px] leading-[19px] whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
        {rows.map((row, index) =>
          'hidden' in row ? (
            // oxlint-disable-next-line react-doctor/no-array-index-as-key -- a line and its words have no identity but their place.
            <Hidden key={index} lines={row.hidden} />
          ) : (
            // oxlint-disable-next-line react-doctor/no-array-index-as-key -- a line and its words have no identity but their place.
            <Line key={index} line={row} />
          )
        )}
      </div>
    </figure>
  )
}
