import React, { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { graphemes } from '../../../../../shared/text/middle-ellipsis'
import { linearWorkspaceLabel } from './bot-linear-copy'

// The gap between the name and " · Not you?" (gap-1).
const TRAIL_GAP_PX = 4

/** The text for the largest count in 1..max that fits, else for 1. */
function longestFitting(
  max: number,
  text: (count: number) => string,
  fits: (text: string) => boolean
): string {
  let best = text(1)
  let low = 2
  let high = max
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    if (fits(text(mid))) {
      best = text(mid)
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return best
}

// Cut between graphemes, so an accent, emoji or conjunct is never split.
const cut = (letters: readonly string[], count: number): string =>
  `${letters.slice(0, count).join('').trimEnd()}…`

/** The longest "<name> in <workspace>" that fits: the URL goes first, then the name shortens, and
 *  only once one letter of the name is left does the workspace shorten. */
function fitWho(
  compose: (name: string, workspace: string) => string,
  parts: { name: string; workspace: string; workspaceWithUrl: string },
  fits: (text: string) => boolean,
  locale: string | undefined
): string {
  for (const text of [
    compose(parts.name, parts.workspaceWithUrl),
    compose(parts.name, parts.workspace)
  ]) {
    if (fits(text)) {
      return text
    }
  }
  const name = graphemes(parts.name, locale)
  const place = graphemes(parts.workspace, locale)
  const person = longestFitting(
    name.length - 1,
    (count) => compose(cut(name, count), parts.workspace),
    fits
  )
  if (fits(person)) {
    return person
  }
  const initial = cut(name, 1)
  return longestFitting(place.length - 1, (count) => compose(initial, cut(place, count)), fits)
}

/** "<name> in <workspace> · Not you?" on one line. The workspace says where the bot turns on, so the
 *  person's name gives way before it, with all of it in a keyboard-reachable tooltip. Fitted by
 *  measuring in the line's own font rather than CSS ellipsis, which can't drop the URL or keep Not you?
 *  4px after the name. */
export function LinearSignedInLine({
  name,
  workspace,
  urlKey,
  onNotYou
}: {
  name: string
  workspace: string
  urlKey: string | undefined
  onNotYou: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const workspaceWithUrl = linearWorkspaceLabel(workspace, urlKey)
  const full = t('bots.linear.connect.who', '{{name}} in {{workspace}}', {
    name,
    workspace: workspaceWithUrl
  })
  const signedInAs = t('bots.connect.signedInAs', 'Signed in as {{who}}', { who: full })
  const lineRef = useRef<HTMLSpanElement>(null)
  const measureRef = useRef<HTMLSpanElement>(null)
  const trailRef = useRef<HTMLSpanElement>(null)
  const [shown, setShown] = useState(full)
  useLayoutEffect(() => {
    const line = lineRef.current
    const measure = measureRef.current
    if (!line || !measure) {
      return undefined
    }
    let live = true
    const fit = (): void => {
      if (!live) {
        return
      }
      const trail = trailRef.current?.getBoundingClientRect().width ?? 0
      const room = line.getBoundingClientRect().width - trail - TRAIL_GAP_PX
      const compose = (person: string, place: string): string =>
        t('bots.linear.connect.who', '{{name}} in {{workspace}}', {
          name: person,
          workspace: place
        })
      setShown(
        fitWho(
          compose,
          { name, workspace, workspaceWithUrl },
          (text) => {
            measure.textContent = text
            return measure.getBoundingClientRect().width <= room
          },
          locale
        )
      )
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(line)
    // The first measure can run on a fallback font.
    void document.fonts.ready.then(fit)
    return () => {
      live = false
      observer.disconnect()
    }
  }, [t, locale, name, workspace, workspaceWithUrl])
  return (
    <span ref={lineRef} className="flex min-w-0 items-center gap-1 whitespace-nowrap">
      <Tooltip>
        <TooltipTrigger asChild>
          {/* Focusable so the full text opens from the keyboard too. relative: the sr-only text is
              clipped here instead of widening the dialog. */}
          <span
            tabIndex={0}
            className="relative min-w-0 truncate rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <span aria-hidden>{shown}</span>
            <span className="sr-only">{signedInAs}</span>
            {/* Where fitWho measures: same font and spacing as the line, taking no room. */}
            <span
              aria-hidden
              className="pointer-events-none invisible absolute size-0 overflow-hidden"
            >
              <span ref={measureRef} className="whitespace-nowrap" />
            </span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-72 break-words">
          {signedInAs}
        </TooltipContent>
      </Tooltip>
      <span ref={trailRef} className="flex shrink-0 items-center gap-1">
        <span aria-hidden>·</span>
        <Button variant="link-muted" size="inlineInherit" onClick={onNotYou}>
          {t('bots.connect.notYou', 'Not you?')}
        </Button>
      </span>
    </span>
  )
}
