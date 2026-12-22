import type { TspSpan } from '../../../../../shared/tsp/tsp-prop-readers'
import { cn } from '@/lib/class-names'
import { useTspRenderContext } from './tsp-render-context'
import { tspSpanTokenClasses } from './tsp-tone-classes'
import { tspWithContentKeys } from './tsp-content-keys'
import { TspGlyphText, tspHasPrivateUseGlyph } from './tsp-named-icon'

/** Draws `TspText` spans; links open only on an explicit click, like OSC 8. */
export function TspRichText({
  spans,
  className
}: {
  spans: readonly TspSpan[]
  className?: string
}): React.JSX.Element {
  const { openLink, readOnly } = useTspRenderContext()
  return (
    <span className={cn('whitespace-pre-wrap break-words', className)}>
      {tspWithContentKeys(spans, (span) => span.t).map(({ item: span, key }) => {
        const glyphs = tspHasPrivateUseGlyph(span.t)
        // The terminal spaces icon runs itself; senders drop the padding.
        const iconRun = glyphs && span.s?.split(' ').includes('icon') === true
        const classes = cn(
          tspSpanTokenClasses(span.s),
          iconRun && 'mx-[0.3em]',
          span.fx === 'shimmer' && 'animate-pulse motion-reduce:animate-none'
        )
        const text = glyphs ? <TspGlyphText text={span.t} /> : span.t
        const style = span.fg ? { color: span.fg } : undefined
        const href = span.href
        if (href) {
          return (
            <a
              key={key}
              href={href}
              className={cn('underline underline-offset-2', classes)}
              style={style}
              target="_blank"
              rel="noreferrer"
              onClick={(event) => {
                // The link is the click's target, not the clickable node around it.
                event.stopPropagation()
                // Never navigate natively: that would skip the pane's link routing. Only web links open.
                event.preventDefault()
                // A closed surface runs no program-supplied action, links included.
                if (!readOnly) {
                  openLink(href, event)
                }
              }}
              // A middle click would open the anchor natively, outside the pane's routing.
              onAuxClick={(event) => event.preventDefault()}
            >
              {text}
            </a>
          )
        }
        return (
          <span key={key} className={classes || undefined} style={style}>
            {text}
          </span>
        )
      })}
    </span>
  )
}
