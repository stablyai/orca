import { cn } from '@/lib/class-names'
import { ChevronDown, Zap } from 'lucide-react'
import { Toggle, toggleVariants } from '@/components/ui/toggle'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type {
  SessionOptionSelectChoice,
  SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { nativeChatSessionChoiceLabel } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import { isFastServiceTier } from '../../../../../../../shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import { loneFastTier } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-speed-tiers'
import { sayNativeChatSessionOptionTranslated as say } from './native-chat-session-option-labels-text'

/** Fits the longest tier name a host lists today; a longer translated name widens both controls alike. */
const SPEED_WIDTH = 'min-w-27'

/** A lone Fast tier toggles like Claude's Fast; anything else opens a list instead of a segmented switcher. */
export function NativeChatSessionSpeedButton(props: {
  label: string
  standard: SessionOptionSelectChoice
  tiers: SessionOptionSelectChoice[]
  current: string | undefined
  disabled: boolean
  onSet: (value: SessionOptionValue) => void
}): React.JSX.Element {
  const { label, standard, tiers, current, disabled, onSet } = props
  const picked = tiers.find((choice) => choice.value === current)
  // An unknown tier names no choice, rather than claiming Standard.
  const shown = picked ?? (current === standard.value ? standard : undefined)
  const nameOf = (choice: SessionOptionSelectChoice) =>
    nativeChatSessionChoiceLabel(choice, say, 'serviceTier')
  // Only Fast takes the toggle and bolt; Flex and other tiers are picked from the list.
  const only = loneFastTier(tiers)
  if (only) {
    return (
      <Toggle
        variant="chip"
        size="xs"
        pressed={Boolean(picked)}
        disabled={disabled}
        onPressedChange={(pressed) => onSet(pressed ? only.value : standard.value)}
        className={SPEED_WIDTH}
      >
        {/* As wide as the list button, so models with one or several speeds swap in place. */}
        <span className="grid justify-items-center">
          {[label, nameOf(standard)].map((name) => (
            // px-4.5 stands in for the list button's bolt, chevron and gaps.
            <span key={name} aria-hidden className="invisible col-start-1 row-start-1 px-4.5">
              {name}
            </span>
          ))}
          <span className="col-start-1 row-start-1 inline-flex items-center gap-2">
            <Zap className={cn('size-3', Boolean(picked) && 'fill-current')} />
            {nameOf(only)}
          </span>
        </span>
      </Toggle>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          aria-label={shown ? `${label}: ${nameOf(shown)}` : label}
          // A menu trigger's data-state names open, not on, so pressed rides on data-pressed.
          data-pressed={Boolean(picked && isFastServiceTier(picked))}
          className={cn(toggleVariants({ variant: 'chip', size: 'xs' }), SPEED_WIDTH)}
        >
          {/* Sized to its widest name, bolt included, so picking a tier never resizes the footer. */}
          <span className="grid">
            {[...new Set([label, ...[standard, ...tiers].map(nameOf)])].map((name) => (
              <span
                key={name}
                aria-hidden={name !== (shown ? nameOf(shown) : label) || undefined}
                className={cn(
                  'col-start-1 row-start-1 inline-flex items-center gap-1',
                  name !== (shown ? nameOf(shown) : label) && 'invisible'
                )}
              >
                <Zap
                  className={cn(
                    'size-3',
                    !(picked && isFastServiceTier(picked) && name === nameOf(picked)) &&
                      'invisible',
                    picked && isFastServiceTier(picked) && name === nameOf(picked) && 'fill-current'
                  )}
                />
                {name}
              </span>
            ))}
          </span>
          <ChevronDown className="size-3 opacity-70" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={8} className="min-w-56">
        <DropdownMenuRadioGroup aria-label={label} value={shown?.value ?? ''} onValueChange={onSet}>
          {[standard, ...tiers].map((choice) => (
            <DropdownMenuRadioItem key={choice.value} value={choice.value}>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span>{nameOf(choice)}</span>
                {choice.description ? (
                  <span className="text-xs text-muted-foreground">{choice.description}</span>
                ) : null}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
