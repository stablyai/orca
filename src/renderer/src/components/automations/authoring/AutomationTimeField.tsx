import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import React from 'react'
import { Clock } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { systemHourCycle } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

const TIME_SHELL_CLASS =
  'flex h-9 w-full items-center gap-2 rounded-md border border-input bg-input/30 px-3 shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30'

/** The clock schedule labels use, so a time is typed the way it is shown. */
const HAS_24_HOUR_CLOCK =
  new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    hourCycle: systemHourCycle
  }).resolvedOptions().hour12 === false

type AutomationClockParts = {
  hour12: number
  minute: number
  period: 'AM' | 'PM'
}

export function parseAutomationTime(value: string): { hour: number; minute: number } {
  const [hour, minute] = value.split(':').map((part) => Number(part))
  return {
    hour: Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : 9,
    minute: Number.isInteger(minute) && minute >= 0 && minute <= 59 ? minute : 0
  }
}

function formatAutomationTimeInput(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

function getHour12Parts(hour: number): Pick<AutomationClockParts, 'hour12' | 'period'> {
  return { hour12: hour % 12 || 12, period: hour >= 12 ? 'PM' : 'AM' }
}

function getAutomationClockParts(time: string): AutomationClockParts {
  const { hour, minute } = parseAutomationTime(time)
  return { ...getHour12Parts(hour), minute }
}

function formatAutomationTimeFromClockParts(parts: AutomationClockParts): string {
  const hour24 =
    parts.period === 'AM'
      ? parts.hour12 === 12
        ? 0
        : parts.hour12
      : parts.hour12 === 12
        ? 12
        : parts.hour12 + 12
  return formatAutomationTimeInput(hour24, parts.minute)
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min
  }
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

/** Resolve typed digits on commit. Empty → min (0 minutes, 1 or 0 hours). */
function resolveDigitCommit(raw: string, value: number, min: number, max: number): number {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return min
  }
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) {
    return value
  }
  return clampInt(parsed, min, max)
}

/** 0 and 13–23 each name one time of day; 1–12 need an AM or PM. */
function parseTypedHour24(raw: string): number | null {
  const hour = raw.trim() === '' ? Number.NaN : Number(raw)
  return hour === 0 || (hour > 12 && hour < 24) ? hour : null
}

/** Step from in-progress text when present, otherwise the committed value. */
function resolveDigitStep(
  raw: string,
  value: number,
  min: number,
  max: number,
  delta: 1 | -1
): number {
  const trimmed = raw.trim()
  const parsed = trimmed === '' ? Number.NaN : Number(trimmed)
  const base = Number.isFinite(parsed) ? clampInt(parsed, min, max) : value
  if (delta === 1) {
    return base >= max ? min : base + 1
  }
  return base <= min ? max : base - 1
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function TimeDigitInput({
  value,
  min,
  max,
  pad = true,
  period,
  ariaLabel,
  onCommit
}: {
  value: number
  min: number
  max: number
  pad?: boolean
  /** Given for a 12-hour clock's hour, which then also takes 0 and 13–23. */
  period?: AutomationClockParts['period']
  ariaLabel: string
  onCommit: (value: number, period?: AutomationClockParts['period']) => void
}): React.JSX.Element {
  const [text, setText] = React.useState(pad ? pad2(value) : String(value))
  const [focused, setFocused] = React.useState(false)
  // Track last emitted commit so blur after 2-digit auto-commit does not re-fire.
  const lastCommittedRef = React.useRef(value)
  // The AM or PM a typed 14 replaced, so correcting it to 9 brings that back.
  const replacedPeriodRef = React.useRef<typeof period>(undefined)

  // Keep the visible digits in sync while the field is not being edited.
  React.useEffect(() => {
    lastCommittedRef.current = value
    if (!focused) {
      setText(pad ? pad2(value) : String(value))
    }
  }, [focused, pad, value])

  const commitValue = (next: number): void => {
    setText(pad ? pad2(next) : String(next))
    const nextPeriod = replacedPeriodRef.current ?? period
    if (next === lastCommittedRef.current && nextPeriod === period) {
      return
    }
    lastCommittedRef.current = next
    onCommit(next, nextPeriod)
  }

  const commit = (raw: string): void => {
    const hour24 = period ? parseTypedHour24(raw) : null
    if (hour24 === null) {
      if (raw === '') {
        // Nothing is left to correct, so the AM or PM on the button counts.
        replacedPeriodRef.current = undefined
      }
      commitValue(resolveDigitCommit(raw, value, min, max))
      return
    }
    // The typed text stays until blur: as "2", one more digit would turn 14 into 23.
    const next = hour24 % 12 || 12
    const nextPeriod = hour24 < 12 ? 'AM' : 'PM'
    if (next === lastCommittedRef.current && nextPeriod === period) {
      return
    }
    replacedPeriodRef.current = replacedPeriodRef.current ?? period
    lastCommittedRef.current = next
    onCommit(next, nextPeriod)
  }

  return (
    <ImeInput
      type="text"
      inputMode="numeric"
      autoComplete="off"
      spellCheck={false}
      aria-label={ariaLabel}
      value={text}
      onFocus={(event) => {
        setFocused(true)
        replacedPeriodRef.current = undefined
        event.currentTarget.select()
      }}
      onBlur={() => {
        setFocused(false)
        commit(text)
      }}
      onChange={(event) => {
        const next = event.target.value.replace(/\D/g, '').slice(0, 2)
        setText(next)
        if (next.length === 2 || (period && next === '0')) {
          commit(next)
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault()
          const delta = event.key === 'ArrowUp' ? 1 : -1
          const hour24 = period ? parseTypedHour24(text) : null
          if (hour24 === null) {
            if (text === '') {
              replacedPeriodRef.current = undefined
            }
            commitValue(resolveDigitStep(text, value, min, max, delta))
          } else {
            const stepped = (hour24 + delta + 24) % 24
            replacedPeriodRef.current = stepped < 12 ? 'AM' : 'PM'
            commitValue(stepped % 12 || 12)
            replacedPeriodRef.current = undefined
          }
          return
        }
        if (event.key === 'Enter') {
          event.currentTarget.blur()
        }
      }}
      className="h-7 w-9 rounded-sm border-0 bg-transparent p-0 text-center text-sm tabular-nums tracking-wide text-foreground outline-none selection:bg-primary/20 focus-visible:bg-accent/50"
    />
  )
}

export function AutomationTimeField({
  time,
  mode = 'time',
  onTimeChange,
  className
}: {
  time: string
  mode?: 'time' | 'minute'
  onTimeChange: (time: string) => void
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const hourLabel = t('auto.components.automations.AutomationTimeField.aa593eb5e2', 'Hour')
  const clock = getAutomationClockParts(time)
  // Read current clock parts in digit commits; sync after render to keep rendering pure.
  const clockRef = React.useRef(clock)
  React.useEffect(() => {
    clockRef.current = getAutomationClockParts(time)
  }, [time])

  const patchTime = (patch: Partial<AutomationClockParts>): void => {
    // Patch the ref immediately so multiple digit commits before parent rendering cannot clobber one another.
    const next = { ...clockRef.current, ...patch }
    clockRef.current = next
    onTimeChange(formatAutomationTimeFromClockParts(next))
  }

  return (
    <div className={cn(TIME_SHELL_CLASS, className)}>
      <Clock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {mode === 'time' ? (
          <>
            {HAS_24_HOUR_CLOCK ? (
              <TimeDigitInput
                value={parseAutomationTime(time).hour}
                min={0}
                max={23}
                ariaLabel={hourLabel}
                onCommit={(hour) => patchTime(getHour12Parts(hour))}
              />
            ) : (
              <TimeDigitInput
                value={clock.hour12}
                min={1}
                max={12}
                pad={false}
                period={clock.period}
                ariaLabel={hourLabel}
                onCommit={(hour12, period) => patchTime({ hour12, period: period ?? clock.period })}
              />
            )}
            <span className="select-none text-sm text-muted-foreground" aria-hidden>
              :
            </span>
            <TimeDigitInput
              value={clock.minute}
              min={0}
              max={59}
              ariaLabel={t('auto.components.automations.AutomationTimeField.32a5e4e35e', 'Minute')}
              onCommit={(minute) => patchTime({ minute })}
            />
            {HAS_24_HOUR_CLOCK ? null : (
              <button
                type="button"
                // The label overrides the visible text, so name the current period explicitly.
                aria-label={`${t(
                  'auto.components.automations.AutomationTimeField.39ec1383f6',
                  'AM or PM'
                )}: ${clock.period}`}
                aria-pressed={clock.period === 'PM'}
                onClick={() => patchTime({ period: clock.period === 'AM' ? 'PM' : 'AM' })}
                className="ml-auto h-7 shrink-0 rounded-sm px-2 text-sm font-medium text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:bg-accent/60 focus-visible:text-foreground"
              >
                {clock.period}
              </button>
            )}
          </>
        ) : (
          <>
            <span className="select-none text-sm text-muted-foreground" aria-hidden>
              :
            </span>
            <TimeDigitInput
              value={clock.minute}
              min={0}
              max={59}
              ariaLabel={t('auto.components.automations.AutomationTimeField.32a5e4e35e', 'Minute')}
              onCommit={(minute) => patchTime({ minute })}
            />
          </>
        )}
      </div>
    </div>
  )
}
