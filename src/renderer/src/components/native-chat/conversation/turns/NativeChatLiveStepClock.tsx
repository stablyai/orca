import { createContext, useContext } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { formatNativeChatDuration } from '../../../../../../shared/native-chat/transcript/turns/native-chat-duration'
import { useNativeChatElapsedSeconds } from './use-native-chat-elapsed-seconds'

/** Client minus host clock, whole seconds; corrects host-stamped starts only. */
export const NativeChatHostClockOffsetContext = createContext(0)

const LABEL = '\u0001'
const DURATION = '\u0002'

/** The label with its clock: only the duration leaf re-renders each second. */
export function NativeChatLiveStepText({
  label,
  startedAt,
  clock,
  joiner,
  className,
  id
}: {
  label: string
  /** Host time the step started; null counts from mount. */
  startedAt: number | null
  clock: boolean
  joiner: 'dot' | 'for'
  className?: string
  id?: string
}): React.JSX.Element {
  const t = useTranslate()
  const values = { label: LABEL, detail: DURATION }
  const pattern =
    joiner === 'for'
      ? t('components.native-chat.tool.stepFor', '{{label}} for {{detail}}', values)
      : t('components.native-chat.tool.stepDetail', '{{label}} · {{detail}}', values)
  const [before = '', rest = ''] = pattern.split(LABEL)
  const [between = '', after = ''] = rest.split(DURATION)
  return (
    <span className="flex min-w-0 items-baseline">
      {/* Announce the step, never the ticking clock. */}
      <span
        id={id}
        aria-live="polite"
        className={cn('min-w-0 truncate shimmer motion-reduce:animate-none', className)}
      >
        {before}
        {label}
      </span>
      {clock ? (
        <NativeChatElapsedLeaf startedAt={startedAt} prefix={between} suffix={after} />
      ) : null}
    </span>
  )
}

function NativeChatElapsedLeaf({
  startedAt,
  prefix,
  suffix
}: {
  startedAt: number | null
  prefix: string
  suffix: string
}): React.JSX.Element {
  const t = useTranslate()
  const offsetMs = useContext(NativeChatHostClockOffsetContext)
  const seconds = useNativeChatElapsedSeconds(
    startedAt === null ? null : startedAt + offsetMs,
    true
  )
  return (
    <span aria-hidden className="shrink-0 whitespace-pre tabular-nums text-chat-foreground-faint">
      {prefix}
      {formatNativeChatDuration(seconds, t)}
      {suffix}
    </span>
  )
}
