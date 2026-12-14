import { useState } from 'react'
import type { ReactNode, Ref } from 'react'
import { Check, ChevronDown, Clock, MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
import { useAppStore } from '@/store'
import { continuesAfterUsageLimit } from '../../../../../shared/native-chat/settings/native-chat-usage-limit-auto-continue'
import {
  openUsageLimitContinueSetting,
  selectResumeOnUsageReset,
  turnOnAutomaticAccountSwitching,
  turnOnUsageLimitAutoContinue,
  type NativeChatUsageLimitAutoContinueState
} from './native-chat-usage-limit-auto-continue-setting'

/** A 24px icon tool whose tooltip and accessible name are the same words. */
export function UsageLimitToolButton({
  label,
  disabled,
  busy,
  pressed,
  onClick,
  children
}: {
  label: string
  disabled?: boolean
  busy?: boolean
  pressed?: boolean
  onClick: () => void
  children: ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="chat-tool"
          size="icon-xs"
          aria-label={label}
          // Why aria-disabled: a natively disabled button drops focus and can't show its tooltip.
          aria-disabled={disabled || undefined}
          aria-busy={busy || undefined}
          aria-pressed={pressed}
          onClick={disabled ? undefined : onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

/** Where focus goes once a control that held it has left: the swapped-in controls, else More. */
export type UsageLimitPendingFocus = 'slot' | 'more' | null

function focusLost(): boolean {
  return document.activeElement === null || document.activeElement === document.body
}

/** Focuses the first usable control in `slot`, else `fallback`, only if focus fell to nowhere. */
export function restoreUsageLimitFocus(
  slot: HTMLElement | null,
  fallback: HTMLElement | null
): void {
  const target =
    slot?.querySelector<HTMLElement>('button:not([disabled]):not([aria-disabled="true"])') ??
    fallback
  if (!target || !focusLost()) {
    return
  }
  target.focus()
  // Radix restores focus to a removed menu trigger after its own deferred work; re-apply only if
  // that left focus nowhere, never over focus the person has since moved.
  requestAnimationFrame(() => {
    if (focusLost() && target.isConnected) {
      target.focus()
    }
  })
}

export type UsageLimitMoreItem = {
  key: string
  label: string
  disabled?: boolean
  onSelect: () => void
}

export function UsageLimitMoreMenu({
  triggerRef,
  items,
  closing = false,
  portalOwnerId
}: {
  triggerRef: Ref<HTMLButtonElement>
  items: readonly UsageLimitMoreItem[]
  /** True while the card is leaving: closes any open menu and suppresses Radix return-focus. */
  closing?: boolean
  /** Stamps the portalled menu with its card instance id so multi-pane focus recovery stays scoped. */
  portalOwnerId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('components.native-chat.usageLimitActions.more', 'More actions')
  const [menuOpen, setMenuOpen] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const open = closing ? false : menuOpen
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={(next) => setMenuOpen(!closing && next)}>
      {/* The label would sit over the open menu it names. */}
      <Tooltip open={tooltipOpen && !open} onOpenChange={setTooltipOpen}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              ref={triggerRef}
              type="button"
              variant="chat-tool"
              size="icon-xs"
              aria-label={label}
            >
              <MoreHorizontal className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="end"
        data-usage-limit-portal={portalOwnerId ?? ''}
        // A pointer close leaves no keyboard ring on More; keyboard closes still return focus
        // unless the card itself is leaving (parent handles focus recovery).
        onCloseAutoFocus={(event) => {
          if (closing || !isKeyboardOrVirtualFocus()) {
            event.preventDefault()
          }
        }}
      >
        {items.map((item) => (
          <DropdownMenuItem key={item.key} disabled={item.disabled} onSelect={item.onSelect}>
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function UsageLimitResumeMenuTool({
  auto,
  autoTime,
  ownResetTime,
  labeled,
  disabled = false,
  closing = false,
  portalOwnerId
}: UsageLimitAutoContinueToolProps): React.JSX.Element {
  const t = useTranslate()
  const switchingOn = useAppStore((s) => s.settings?.automaticAccountSwitching === true)
  const autoContinueOn = useAppStore(
    (s) => s.settings?.nativeChatAutoContinueAfterUsageLimit === true
  )
  const [menuOpen, setMenuOpen] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const open = closing ? false : menuOpen
  const defaultLabel = t(
    'components.native-chat.usageLimitActions.continueAutomatically',
    'Continue automatically'
  )
  const label =
    auto.kind === 'cancelled'
      ? t('components.native-chat.usageLimitActions.wontContinue', "Won't continue automatically")
      : !(switchingOn || autoContinueOn)
        ? defaultLabel
        : switchingOn
          ? t(
              'components.native-chat.usageLimitActions.switchingAutomatically',
              'Switching accounts automatically'
            )
          : auto.kind === 'scheduled' && (autoTime ?? ownResetTime)
            ? t('components.native-chat.usageLimitActions.continuesAt', 'Continues at {{time}}', {
                time: autoTime ?? ownResetTime
              })
            : defaultLabel
  const selected = switchingOn ? 'switch' : autoContinueOn ? 'reset' : ''
  const resumeLabel = ownResetTime
    ? t(
        'components.native-chat.usageLimitActions.resumeOnResetAt',
        'Resume when usage resets ({{time}})',
        {
          time: labeled ? ownResetTime.replace(/\s/g, '\u00a0') : ownResetTime
        }
      )
    : t('components.native-chat.usageLimitActions.resumeOnReset', 'Resume when usage resets')
  const busy =
    disabled || saving || auto.resumeDisabled || (auto.kind === 'scheduled' && auto.cancelDisabled)
  const pick = (apply: () => Promise<boolean>, alwaysRearm = false): void => {
    setSaving(true)
    void apply().then((ok) => {
      setSaving(false)
      if (ok && !auto.resumeDisabled && (alwaysRearm || auto.kind === 'cancelled')) {
        auto.resume?.()
      }
    })
  }
  const Choice = labeled ? DropdownMenuItem : DropdownMenuRadioItem
  const choiceProps = labeled
    ? { role: 'menuitemradio' as const, className: CHOICE_ROW }
    : { indicator: 'check' as const }
  const switchClass = labeled ? 'grid min-w-0 flex-1 gap-0.5' : 'inline-flex items-center gap-1.5'
  const cancelProps = labeled ? { className: CANCEL_ROW } : { inset: true }
  return (
    <DropdownMenu
      modal={false}
      open={open}
      onOpenChange={(n) => setMenuOpen(!closing && !busy && n)}
    >
      <Tooltip open={tooltipOpen && !open} onOpenChange={setTooltipOpen}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="chat-tool"
              size={labeled ? 'xs' : 'icon-xs'}
              className={labeled ? 'group/auto max-w-full' : undefined}
              aria-label={labeled ? undefined : label}
              aria-disabled={busy || undefined}
              aria-pressed={labeled ? switchingOn : auto.kind === 'scheduled'}
            >
              {labeled ? (
                <>
                  {switchingOn && <Check className="size-3.5 shrink-0" />}
                  <span className="max-w-full truncate">
                    {t('accounts.directory.autoShort', 'Auto-switch')}
                  </span>
                  <ChevronDown className="size-3 shrink-0 opacity-70 transition-transform duration-150 group-aria-expanded/auto:rotate-180 motion-reduce:transition-none" />
                </>
              ) : (
                <Clock className="size-3.5" />
              )}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align={labeled ? 'start' : 'end'}
        className={
          labeled
            ? 'w-80 max-w-[calc(100vw-1rem)] max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))]'
            : undefined
        }
        data-usage-limit-portal={portalOwnerId ?? ''}
        onCloseAutoFocus={(e) => (closing || !isKeyboardOrVirtualFocus()) && e.preventDefault()}
      >
        {labeled && (
          <DropdownMenuLabel className="flex items-center justify-between">
            <span className="min-w-0 truncate">{defaultLabel}</span>
            <span className="ml-3 shrink-0 rounded-full bg-black/5 px-1.5 leading-4 font-medium dark:bg-white/8">
              {t('components.settings.hostScope.thisComputer', 'This computer')}
            </span>
          </DropdownMenuLabel>
        )}
        <DropdownMenuRadioGroup value={selected}>
          <Choice
            value="switch"
            {...choiceProps}
            aria-checked={selected === 'switch'}
            disabled={busy}
            onSelect={() => pick(turnOnAutomaticAccountSwitching, true)}
          >
            <span className={switchClass}>
              {t(
                'components.native-chat.usageLimitActions.switchAccountsAutomatically',
                'Switch accounts automatically'
              )}
              {labeled ? (
                <span className="text-xs leading-4 text-muted-foreground">
                  {t(
                    'accounts.directory.auto',
                    'Try the next eligible account when a usage limit is reached.'
                  )}
                </span>
              ) : !switchingOn ? (
                <span className="inline-block rounded-full bg-status-success/16 px-1.5 text-2xs leading-4 font-semibold whitespace-nowrap text-status-success">
                  {t('components.native-chat.question.recommended', 'Recommended')}
                </span>
              ) : null}
            </span>
            {labeled && <Check aria-hidden="true" className={CHOICE_CHECK} />}
          </Choice>
          <Choice
            value="reset"
            {...choiceProps}
            aria-checked={selected === 'reset'}
            disabled={busy}
            onSelect={() => pick(selectResumeOnUsageReset)}
          >
            {resumeLabel}
            {labeled && <Check aria-hidden="true" className={CHOICE_CHECK} />}
          </Choice>
        </DropdownMenuRadioGroup>
        {auto.kind === 'scheduled' ? (
          <>
            {!labeled && <DropdownMenuSeparator />}
            <DropdownMenuItem {...cancelProps} disabled={busy} onSelect={auto.cancel}>
              {t(
                'components.native-chat.usageLimitActions.cancelAt',
                "Don't continue at {{time}}",
                { time: labeled ? autoTime?.replace(/\s/g, '\u00a0') : autoTime }
              )}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// Labeled rows share one flush-left text rail with the header. The check always holds its slot so
// every title ends at the same edge; the chosen row keeps a fill quieter than focus.
const CHOICE_ROW =
  'group/choice items-start gap-3 rounded-[7px] py-[7px] not-first:mt-0.5 aria-checked:not-focus:bg-black/4 dark:aria-checked:not-focus:bg-white/8'
const CHOICE_CHECK =
  'invisible mt-px ml-auto size-3.5 text-foreground group-aria-checked/choice:visible'
const CANCEL_ROW = `${CHOICE_ROW} text-muted-foreground`

type UsageLimitAutoContinueToolProps = {
  auto: NativeChatUsageLimitAutoContinueState
  autoTime: string | null
  ownResetTime?: string | null
  labeled?: boolean
  canAutoSwitch?: boolean
  disabled?: boolean
  closing?: boolean
  portalOwnerId?: string
}

export function UsageLimitAutoContinueTool(
  props: UsageLimitAutoContinueToolProps
): React.JSX.Element {
  const { auto, autoTime, disabled = false } = props
  const t = useTranslate()
  const settingOn = useAppStore((state) => continuesAfterUsageLimit(state.settings))
  if (props.canAutoSwitch) {
    return <UsageLimitResumeMenuTool {...props} />
  }
  if (auto.kind === 'scheduled') {
    return (
      <UsageLimitToolButton
        label={t(
          'components.native-chat.usageLimitActions.cancelAt',
          "Don't continue at {{time}}",
          { time: autoTime }
        )}
        pressed
        disabled={disabled || auto.cancelDisabled}
        onClick={auto.cancel}
      >
        <Clock className="size-3.5" />
      </UsageLimitToolButton>
    )
  }
  // Why resume: the global setting can't clear this chat's own cancel.
  const resume = auto.kind === 'cancelled' ? auto.resume : undefined
  if (resume || (auto.kind === 'off' && !settingOn)) {
    const turnOn = (): void => {
      if (!settingOn) {
        turnOnUsageLimitAutoContinue()
      }
      resume?.()
    }
    return (
      <UsageLimitToolButton
        label={t(
          'components.native-chat.usageLimitActions.turnOnAutoContinue',
          'Auto-continue on reset'
        )}
        pressed={false}
        disabled={disabled || auto.resumeDisabled}
        onClick={turnOn}
      >
        <Clock className="size-3.5" />
      </UsageLimitToolButton>
    )
  }
  return (
    <UsageLimitToolButton
      label={
        auto.kind === 'cancelled'
          ? t(
              'components.native-chat.usageLimitActions.wontContinue',
              "Won't continue automatically"
            )
          : t(
              'components.native-chat.usageLimitActions.autoContinueSettings',
              'Auto-continue settings'
            )
      }
      disabled={disabled}
      onClick={openUsageLimitContinueSetting}
    >
      <Clock className="size-3.5" />
    </UsageLimitToolButton>
  )
}
