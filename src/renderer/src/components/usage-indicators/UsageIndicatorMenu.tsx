import React, { useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import { DropdownMenu, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  USAGE_PACE_THRESHOLD_MAX,
  USAGE_PACE_THRESHOLD_MIN,
  type UsagePaceColorBand,
  type UsageWindowChoice
} from '../../../../shared/agent-usage/display/usage-pace'
import { useStatusBarController } from '../status-bar/composition/use-status-bar-controller'
import { UsageRosterMenuContent } from '../status-bar/usage/UsageRosterMenuContent'
import {
  setUsagePaceColorThresholds,
  setUsageWindowChoice,
  useUsagePaceColorThresholds,
  useUsageWindowChoice
} from './usage-indicator-preferences'
import { USAGE_PACE_BAND_BG_CLASS } from './usage-indicator-labels'

type Side = 'top' | 'right' | 'bottom' | 'left'

/** The rings' and composer meter's pop-up: the status bar's Usage popover, opened from where it was clicked. */
export function UsageIndicatorMenu({
  side,
  align,
  followFocusedOwner,
  children
}: {
  side: Side
  followFocusedOwner?: boolean
  align: 'start' | 'center' | 'end'
  /** The trigger; it receives the menu's open state and handlers. */
  children: React.ReactElement
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      {/* Mounted only while open: the controller reads every provider's state. */}
      {open ? (
        <UsageIndicatorMenuBody
          side={side}
          align={align}
          followFocusedOwner={followFocusedOwner}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </DropdownMenu>
  )
}

function UsageIndicatorMenuBody({
  side,
  align,
  followFocusedOwner,
  onClose
}: {
  side: Side
  followFocusedOwner?: boolean
  align: 'start' | 'center' | 'end'
  onClose: () => void
}): React.JSX.Element | null {
  const controller = useStatusBarController(false, { ignoreVisibility: true, followFocusedOwner })
  if (!controller) {
    return null
  }
  return (
    <UsageRosterMenuContent
      controller={controller}
      side={side}
      align={align}
      collisionPadding={{ top: 8, bottom: 32, left: 8, right: 8 }}
      header={<UsageIndicatorOptions />}
      onNavigate={onClose}
    />
  )
}

/** The 5-hour / weekly choice and the pace color thresholds the rings and composer meters share. */
function UsageIndicatorOptions(): React.JSX.Element {
  const t = useTranslate()
  const choice = useUsageWindowChoice()
  const thresholds = useUsagePaceColorThresholds()
  const choices: { value: UsageWindowChoice; label: string }[] = [
    { value: 'session', label: t('usageIndicators.window.session', '5 hours') },
    { value: 'weekly', label: t('usageIndicators.window.weekly', 'Weekly') }
  ]
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-border/60 px-3.5 pb-2.5 pt-3 text-[11px] text-muted-foreground"
      data-usage-indicator-options=""
    >
      <div className="flex items-center gap-1.5">
        <span>{t('usageIndicators.window.label', 'Rings and chat meter show')}</span>
        <div
          role="group"
          aria-label={t('usageIndicators.window.label', 'Rings and chat meter show')}
          className="inline-flex items-center rounded-md border border-border/70 bg-muted/40 p-0.5"
        >
          {choices.map((option) => {
            const active = choice === option.value
            return (
              <DropdownMenuItem
                key={option.value}
                asChild
                onSelect={(event) => {
                  event.preventDefault()
                  setUsageWindowChoice(option.value)
                }}
              >
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  className={cn(
                    'rounded px-2 py-0.5 text-[11px] leading-4 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                    active
                      ? 'bg-background font-medium text-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {option.label}
                </button>
              </DropdownMenuItem>
            )
          })}
        </div>
      </div>
      <div
        className="flex items-center gap-2"
        aria-label={t('usageIndicators.pace.label', 'Pace colors')}
      >
        <span>{t('usageIndicators.pace.label', 'Pace colors')}</span>
        <PaceThresholdStepper
          band="green"
          value={thresholds.greenMaxOverPacePct}
          label={t('usageIndicators.pace.green', 'Green up to {{value}}% over pace', {
            value: thresholds.greenMaxOverPacePct
          })}
          onChange={(value) =>
            setUsagePaceColorThresholds({
              greenMaxOverPacePct: value,
              yellowMaxOverPacePct: Math.max(thresholds.yellowMaxOverPacePct, value)
            })
          }
        />
        <PaceThresholdStepper
          band="yellow"
          value={thresholds.yellowMaxOverPacePct}
          label={t('usageIndicators.pace.yellow', 'Yellow up to {{value}}% over pace', {
            value: thresholds.yellowMaxOverPacePct
          })}
          onChange={(value) =>
            setUsagePaceColorThresholds({
              greenMaxOverPacePct: Math.min(thresholds.greenMaxOverPacePct, value),
              yellowMaxOverPacePct: value
            })
          }
        />
      </div>
    </div>
  )
}

function PaceThresholdStepper({
  band,
  value,
  label,
  onChange
}: {
  band: UsagePaceColorBand
  value: number
  label: string
  onChange: (value: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const step = (delta: number) => (event: Event) => {
    event.preventDefault()
    onChange(Math.min(USAGE_PACE_THRESHOLD_MAX, Math.max(USAGE_PACE_THRESHOLD_MIN, value + delta)))
  }
  return (
    <span className="inline-flex items-center gap-0.5" title={label}>
      <span aria-hidden className={cn('size-2 rounded-full', USAGE_PACE_BAND_BG_CLASS[band])} />
      <DropdownMenuItem asChild disabled={value <= USAGE_PACE_THRESHOLD_MIN} onSelect={step(-1)}>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t('usageIndicators.pace.decrease', 'Lower: {{label}}', { label })}
        >
          <Minus className="size-3" />
        </Button>
      </DropdownMenuItem>
      <span className="min-w-7 text-center tabular-nums text-foreground" aria-live="polite">
        +{value}%
      </span>
      <DropdownMenuItem asChild disabled={value >= USAGE_PACE_THRESHOLD_MAX} onSelect={step(1)}>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t('usageIndicators.pace.increase', 'Raise: {{label}}', { label })}
        >
          <Plus className="size-3" />
        </Button>
      </DropdownMenuItem>
    </span>
  )
}
