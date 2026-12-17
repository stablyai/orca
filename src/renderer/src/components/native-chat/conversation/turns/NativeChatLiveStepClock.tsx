import { createContext, useContext } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { observeOffscreenAnimation } from '@/lib/window-activity/offscreen-animation-pause'
import { handleShimmerAnimationStart } from '@/components/ui/shared-animation-clock'
import { formatNativeChatDuration } from '../../../../../../shared/native-chat/transcript/turns/native-chat-duration'
import { useNativeChatElapsedSeconds } from './use-native-chat-elapsed-seconds'

/** Client minus host clock, whole seconds; corrects host-stamped starts only. */
export const NativeChatHostClockOffsetContext = createContext(0)

// Stepped on the spinner's ~12 Hz clock and paused offscreen: a smooth shimmer repaints every frame.
const LIVE_SHIMMER = 'shimmer shimmer-duration-2400 shimmer-steps-30 motion-reduce:animate-none'
const LABEL = '\u0001'
const DURATION = '\u0002'

/** The label with its clock: only the duration leaf re-renders each second. One label element
 *  across live and settled states, so its polite region keeps announcing changes. */
export function NativeChatLiveStepText({
  label,
  startedAt,
  clock,
  joiner,
  shimmer = true,
  detail,
  mark,
  shownLabel,
  labelRef,
  rowRef,
  fillRow = false,
  className,
  id
}: {
  label: string
  /** Host time the step started; null counts from mount. */
  startedAt: number | null
  clock: boolean
  joiner: 'dot' | 'for'
  shimmer?: boolean
  /** Shimmering words in the clock's place, e.g. "Thinking"; ignored while a clock shows. */
  detail?: string
  /** Marks that belong to the label, e.g. its done check; they sit between it and the detail. */
  mark?: React.ReactNode
  /** The label as drawn when cut to fit; the whole label still names the row. */
  shownLabel?: string | null
  /** The label element, for measuring; unused while it shimmers. */
  labelRef?: React.Ref<HTMLSpanElement>
  /** The row holding the label and its trail, for measuring. */
  rowRef?: React.Ref<HTMLSpanElement>
  /** The row fills its line, so its width is the label's room beside the trail. */
  fillRow?: boolean
  className?: string
  id?: string
}): React.JSX.Element {
  const t = useTranslate()
  const values = { label: LABEL, detail: DURATION }
  const trails = clock || detail !== undefined
  const pattern = trails
    ? joiner === 'for'
      ? t('components.native-chat.tool.stepFor', '{{label}} for {{detail}}', values)
      : t('components.native-chat.tool.stepDetail', '{{label}} · {{detail}}', values)
    : LABEL
  const parts = splitClockPattern(pattern)
  const leaf = clock ? (
    <NativeChatElapsedLeaf
      startedAt={startedAt}
      prefix={parts.leafPrefix}
      suffix={parts.leafSuffix}
    />
  ) : detail !== undefined ? (
    // Hidden like the clock: the label alone names the row.
    <span aria-hidden className="shrink-0 whitespace-pre text-chat-foreground-faint">
      {parts.leafPrefix}
      <span
        ref={observeOffscreenAnimation}
        onAnimationStart={handleShimmerAnimationStart}
        className={cn('text-chat-foreground', LIVE_SHIMMER)}
      >
        {detail}
      </span>
      {parts.leafSuffix}
    </span>
  ) : null
  return (
    <span
      ref={rowRef}
      className={trails ? cn('flex min-w-0 items-baseline', fillRow && 'flex-1') : 'contents'}
    >
      {parts.durationFirst ? leaf : null}
      {/* Announce the step, never the ticking clock. */}
      <span
        ref={shimmer ? observeOffscreenAnimation : labelRef}
        onAnimationStart={shimmer ? handleShimmerAnimationStart : undefined}
        id={id}
        aria-live="polite"
        className={cn('min-w-0', shimmer && LIVE_SHIMMER, className)}
      >
        {parts.labelBefore}
        {shownLabel ? (
          <>
            <span aria-hidden>{shownLabel}</span>
            <span className="sr-only">{label}</span>
          </>
        ) : (
          label
        )}
        {parts.labelAfter}
      </span>
      {mark ? (
        <span className="flex h-[1lh] shrink-0 items-center gap-1.5 self-start ps-1.5">{mark}</span>
      ) : null}
      {parts.durationFirst ? null : leaf}
    </span>
  )
}

/** Locales may put the duration before the label; text between them goes with the clock. */
function splitClockPattern(pattern: string): {
  durationFirst: boolean
  labelBefore: string
  labelAfter: string
  leafPrefix: string
  leafSuffix: string
} {
  const labelAt = pattern.indexOf(LABEL)
  const durationAt = pattern.indexOf(DURATION)
  if (labelAt === -1 || durationAt === -1) {
    return {
      durationFirst: false,
      labelBefore: '',
      labelAfter: '',
      leafPrefix: ' ',
      leafSuffix: ''
    }
  }
  const head = pattern.slice(0, Math.min(labelAt, durationAt))
  const middle = pattern.slice(Math.min(labelAt, durationAt) + 1, Math.max(labelAt, durationAt))
  const tail = pattern.slice(Math.max(labelAt, durationAt) + 1)
  return durationAt < labelAt
    ? {
        durationFirst: true,
        labelBefore: '',
        labelAfter: tail,
        leafPrefix: head,
        leafSuffix: middle
      }
    : {
        durationFirst: false,
        labelBefore: head,
        labelAfter: '',
        leafPrefix: middle,
        leafSuffix: tail
      }
}

function NativeChatElapsedLeaf({
  startedAt,
  prefix,
  suffix
}: {
  startedAt: number | null
  prefix: string
  suffix: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const offsetMs = useContext(NativeChatHostClockOffsetContext)
  const seconds = useNativeChatElapsedSeconds(
    startedAt === null ? null : startedAt + offsetMs,
    true
  )
  // A clock reading 0s says nothing; the label stands alone until the first second.
  if (seconds < 1) {
    return null
  }
  return (
    <span aria-hidden className="shrink-0 whitespace-pre tabular-nums text-chat-foreground-faint">
      {prefix}
      {formatNativeChatDuration(seconds, t)}
      {suffix}
    </span>
  )
}
