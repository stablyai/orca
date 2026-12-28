import { useId, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Slider } from '@/components/ui/slider'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { AUTO_AUTO_COMPACT_WINDOW } from '#shared/agent-session/options/auto-compact-window'
import {
  autoCompactWindowAlreadyFull,
  autoCompactWindowSizeLabel
} from '#shared/native-chat/auto-compact-window-choice'
import { useDeferredPending } from '../mcp/use-deferred-pending'
import {
  AUTO_COMPACT_WINDOW_LINE_VALUES,
  autoCompactWindowLinePosition,
  LAST_AUTO_COMPACT_WINDOW_LINE_POSITION
} from './auto-compact-window-line'
import type { NativeChatAutoCompactWindow } from './use-structured-agent-session-auto-compact-window'

const STEP_BY_ARROW_KEY = new Map([
  ['ArrowLeft', -1],
  ['ArrowDown', -1],
  ['ArrowRight', 1],
  ['ArrowUp', 1]
])

/** Sets how full this chat gets before Claude compacts it: Claude's default or one of the stops. */
export function NativeChatAutoCompactWindowControl({
  control,
  usedTokens,
  ref
}: {
  control: NativeChatAutoCompactWindow
  usedTokens: number | null
  ref: React.Ref<HTMLDivElement>
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const [dragged, setDragged] = useState<string | null>(null)
  const spinning = useDeferredPending(control.saving)
  const value = dragged ?? control.value
  const position = autoCompactWindowLinePosition(value)
  const disabled = control.environmentOverride || !control.writable

  const pick = (next: string): void => {
    setDragged(null)
    if (next !== control.value) {
      control.pick(next)
    }
  }
  const pickPosition = (next: number): void => pick(AUTO_COMPACT_WINDOW_LINE_VALUES[next]!)

  const label = t(
    'components.native-chat.contextUsage.autoCompactWindow.title',
    'Auto-compact window'
  )
  const valueLabel =
    value === AUTO_AUTO_COMPACT_WINDOW
      ? t('components.native-chat.contextUsage.autoCompactWindow.auto', 'Auto')
      : (autoCompactWindowSizeLabel(value) ??
        t('components.native-chat.contextUsage.autoCompactWindow.default', "Claude's default"))

  return (
    <div
      ref={ref}
      role="group"
      aria-labelledby={`${id}-label`}
      aria-describedby={`${id}-hint`}
      aria-busy={control.saving}
      className="mt-3 border-t border-border pt-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            id={`${id}-label`}
            className="min-w-0 text-xs leading-tight font-medium text-foreground"
          >
            {label}
          </span>
          <span className="flex size-3 shrink-0 text-muted-foreground">
            {spinning ? <LoadingSpinner className="size-3" /> : null}
          </span>
        </div>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{valueLabel}</span>
      </div>
      <div className="relative mt-3">
        {/* Inset by half a thumb, so each dot sits where the thumb stops. */}
        <div aria-hidden className={cn('absolute inset-x-2 top-1/2', disabled && 'opacity-50')}>
          {AUTO_COMPACT_WINDOW_LINE_VALUES.map((stop, index) => (
            <span
              key={stop}
              className={cn(
                'absolute size-2 -translate-1/2 rounded-full',
                index < position ? 'bg-primary' : 'bg-muted-foreground',
                // A disabled thumb is see-through.
                index === position && 'invisible'
              )}
              style={{ left: `${(index / LAST_AUTO_COMPACT_WINDOW_LINE_POSITION) * 100}%` }}
            />
          ))}
        </div>
        <Slider
          value={[position]}
          min={0}
          max={LAST_AUTO_COMPACT_WINDOW_LINE_POSITION}
          step={1}
          disabled={disabled}
          thumbLabels={[label]}
          thumbValueLabels={[valueLabel]}
          onValueChange={([next]) => setDragged(AUTO_COMPACT_WINDOW_LINE_VALUES[next!]!)}
          onValueCommit={([next]) => pickPosition(next!)}
          onLostPointerCapture={() => setDragged(null)}
          onKeyDown={(event) => {
            const step = STEP_BY_ARROW_KEY.get(event.key)
            // From a size set by the CLI, an arrow goes to the next stop rather than past it.
            if (step !== undefined && !Number.isInteger(position)) {
              event.preventDefault()
              pickPosition(step > 0 ? Math.ceil(position) : Math.floor(position))
            }
          }}
        />
      </div>
      <div className="relative mx-2 mt-1 h-5">
        {AUTO_COMPACT_WINDOW_LINE_VALUES.map((stop, index) => (
          <Button
            key={stop}
            type="button"
            variant="ghost-muted"
            size="xs-tight"
            disabled={disabled}
            // The slider reaches every stop by keyboard; these only widen the click target.
            tabIndex={-1}
            aria-hidden
            className={cn(
              'absolute h-5',
              index === 0
                ? '-left-3'
                : index === LAST_AUTO_COMPACT_WINDOW_LINE_POSITION
                  ? '-right-3'
                  : '-translate-x-1/2'
            )}
            style={
              index === 0 || index === LAST_AUTO_COMPACT_WINDOW_LINE_POSITION
                ? undefined
                : { left: `${(index / LAST_AUTO_COMPACT_WINDOW_LINE_POSITION) * 100}%` }
            }
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => pick(stop)}
          >
            <span
              className={cn('font-normal tabular-nums', index === position && 'text-foreground')}
            >
              {autoCompactWindowSizeLabel(stop) ??
                t('components.native-chat.contextUsage.autoCompactWindow.defaultStop', 'Default')}
            </span>
          </Button>
        ))}
      </div>
      {!control.environmentOverride && autoCompactWindowAlreadyFull(value, usedTokens) ? (
        <p role="status" className="mt-2 flex gap-1.5 text-2xs text-status-warning-text">
          <TriangleAlert aria-hidden className="mt-0.5 size-3 shrink-0" />
          {t(
            'components.native-chat.contextUsage.autoCompactWindow.alreadyFull',
            'This chat already fills that window, so Claude will compact it on your next message.'
          )}
        </p>
      ) : null}
      <p id={`${id}-hint`} className="mt-2 text-2xs text-muted-foreground">
        {control.environmentOverride
          ? t(
              'components.native-chat.contextUsage.autoCompactWindow.environmentOverride',
              '{{variable}} is set on this host and decides the window.',
              { variable: 'CLAUDE_CODE_AUTO_COMPACT_WINDOW' }
            )
          : t(
              'components.native-chat.contextUsage.autoCompactWindow.hint',
              "Applies to this chat only, from your next message. Claude caps it at the model's limit."
            )}
      </p>
    </div>
  )
}
