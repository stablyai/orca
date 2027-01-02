import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, Ref, RefObject } from 'react'
import { Clock, MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { continuesAfterUsageLimit } from '../../../../../shared/native-chat/settings/native-chat-usage-limit-auto-continue'
import {
  openUsageLimitContinueSetting,
  selectResumeOnUsageReset,
  turnOnAutomaticAccountSwitching,
  turnOnUsageLimitAutoContinue,
  type NativeChatUsageLimitAutoContinueState
} from './native-chat-usage-limit-auto-continue-setting'

/** A 24px icon tool whose tooltip and accessible name are the same words. */
function UsageLimitToolButton({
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

/** The card's `@max-[360px]` in script. */
const SWITCHER_FITS_WIDTH = 360

/** Below this card's 360px width the picked card's account switcher has no room beside Continue, so
 *  More carries it: the item takes its words from the switcher and opens its menu. */
export function usePickedAccountSwitcher(): {
  switcherRef: RefObject<HTMLSpanElement | null>
  onMoreOpen: () => void
  items: UsageLimitMoreItem[]
} {
  const switcherRef = useRef<HTMLSpanElement>(null)
  const [item, setItem] = useState<UsageLimitMoreItem | null>(null)
  const onMoreOpen = (): void => {
    const slot = switcherRef.current
    const button = slot?.querySelector('button')
    const card = slot?.closest('[data-native-chat-joined-card]')
    // By width, not by sight: keyboard focus shows the switcher for a moment.
    if (!button || !card || card.clientWidth >= SWITCHER_FITS_WIDTH) {
      setItem(null)
      return
    }
    setItem({
      key: 'switchAccount',
      label: button.ariaLabel ?? '',
      disabled: button.ariaDisabled === 'true',
      afterClose: true,
      onSelect: () => {
        const current = switcherRef.current?.querySelector('button')
        if (current?.ariaHasPopup) {
          current.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        } else {
          current?.click()
        }
      }
    })
  }
  return { switcherRef, onMoreOpen, items: item ? [item] : [] }
}

/** Lets Orca continue this chat again after its own cancel, turning the setting on when it is off. */
function useTurnOnAutoContinue(
  auto: NativeChatUsageLimitAutoContinueState | null,
  agent: string | undefined
): { settingOn: boolean; resume: (() => void) | undefined; turnOn: () => void } {
  const settingOn = useAppStoreKey('settings', (settings) =>
    continuesAfterUsageLimit(settings, agent)
  )
  // Why resume: the global setting can't clear this chat's own cancel.
  const resume = auto?.kind === 'cancelled' ? auto.resume : undefined
  return {
    settingOn,
    resume,
    turnOn: () => {
      if (!settingOn) {
        turnOnUsageLimitAutoContinue()
      }
      resume?.()
    }
  }
}

/** The picked card has no clock, so More brings a cancelled wait back in the clock's words. */
export function usePickedResumeItems(
  auto: NativeChatUsageLimitAutoContinueState | null,
  { agent, shown, disabled }: { agent: string | undefined; shown: boolean; disabled: boolean }
): UsageLimitMoreItem[] {
  const t = useTranslate()
  const { resume, turnOn } = useTurnOnAutoContinue(auto, agent)
  return shown && resume && auto
    ? [
        {
          key: 'resume',
          label: t(
            'components.native-chat.usageLimitActions.turnOnAutoContinue',
            'Auto-continue on reset'
          ),
          disabled: disabled || (auto.kind === 'cancelled' && auto.resumeDisabled),
          onSelect: turnOn
        }
      ]
    : []
}

/** Holds the swappable controls; asks for focus to move on when it leaves while it (or a menu it
 *  opened) had focus. */
export function UsageLimitFocusSlot({
  pendingFocus,
  children
}: {
  pendingFocus: RefObject<UsageLimitPendingFocus>
  children: ReactNode
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  // React focus events bubble through portals, so a focused account-menu item counts as inside.
  const ownsFocus = useRef(false)
  useLayoutEffect(() => {
    const element = ref.current
    return () => {
      if (ownsFocus.current || element?.contains(document.activeElement)) {
        pendingFocus.current = 'slot'
      }
    }
  }, [pendingFocus])
  return (
    <div
      ref={ref}
      className="flex shrink-0 items-center gap-0.5"
      onFocus={() => {
        ownsFocus.current = true
      }}
      onBlur={() => {
        ownsFocus.current = false
      }}
    >
      {children}
    </div>
  )
}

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
  /** Opens another menu, so it runs once this one has closed and let go of focus. */
  afterClose?: boolean
  onSelect: () => void
}

export function UsageLimitMoreMenu({
  triggerRef,
  items,
  onOpen,
  closing = false,
  portalOwnerId
}: {
  triggerRef: Ref<HTMLButtonElement>
  items: readonly UsageLimitMoreItem[]
  onOpen: () => void
  /** True while the card is leaving: closes any open menu and suppresses Radix return-focus. */
  closing?: boolean
  /** Stamps the portalled menu with its card instance id so multi-pane focus recovery stays scoped. */
  portalOwnerId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('components.native-chat.usageLimitActions.more', 'More actions')
  const [menuOpen, setMenuOpen] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const afterClose = useRef<(() => void) | null>(null)
  const open = closing ? false : menuOpen
  return (
    <DropdownMenu
      modal={false}
      open={open}
      onOpenChange={(next) => {
        if (next) {
          onOpen()
        }
        setMenuOpen(!closing && next)
      }}
    >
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
          const next = afterClose.current
          afterClose.current = null
          if (next && !closing) {
            event.preventDefault()
            next()
            return
          }
          if (closing || !isKeyboardOrVirtualFocus()) {
            event.preventDefault()
          }
        }}
      >
        {items.map((item) => (
          <DropdownMenuItem
            key={item.key}
            disabled={item.disabled}
            onSelect={() => {
              if (item.afterClose) {
                afterClose.current = item.onSelect
              } else {
                item.onSelect()
              }
            }}
          >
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
  agent,
  disabled = false,
  closing = false,
  portalOwnerId
}: UsageLimitAutoContinueToolProps): React.JSX.Element {
  const t = useTranslate()
  const switchingOn = useAppStoreKey('settings', (s) => isAutomaticSwitchingOn(s, agent))
  const autoContinueOn =
    useAppStoreKey('settings', (s) => s?.nativeChatAutoContinueAfterUsageLimit) === true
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
  const resumeLabel = ownResetTime
    ? t(
        'components.native-chat.usageLimitActions.resumeOnResetAt',
        'Resume when usage resets ({{time}})',
        {
          time: ownResetTime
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
  return (
    <DropdownMenu
      modal={false}
      open={open}
      onOpenChange={(n) => setMenuOpen(!closing && !disabled && n)}
    >
      <Tooltip open={tooltipOpen && !open} onOpenChange={setTooltipOpen}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="chat-tool"
              size="icon-xs"
              aria-label={label}
              aria-disabled={disabled || undefined}
              aria-pressed={auto.kind === 'scheduled'}
            >
              <Clock className="size-3.5" />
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
        onCloseAutoFocus={(e) => (closing || !isKeyboardOrVirtualFocus()) && e.preventDefault()}
      >
        <DropdownMenuRadioGroup value={switchingOn ? 'switch' : autoContinueOn ? 'reset' : ''}>
          <DropdownMenuRadioItem
            value="switch"
            indicator="check"
            disabled={busy}
            onSelect={() => pick(() => turnOnAutomaticAccountSwitching(agent), true)}
          >
            <span className="inline-flex items-center gap-1.5">
              <span>
                {t(
                  'components.native-chat.usageLimitActions.switchAccountsAutomatically',
                  'Switch accounts automatically'
                )}
              </span>
              {!switchingOn ? (
                <span className="inline-block rounded-full bg-status-success/16 px-1.5 text-2xs leading-4 font-semibold whitespace-nowrap text-status-success">
                  {t('components.native-chat.question.recommended', 'Recommended')}
                </span>
              ) : null}
            </span>
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem
            value="reset"
            indicator="check"
            disabled={busy}
            onSelect={() => pick(() => selectResumeOnUsageReset(agent))}
          >
            {resumeLabel}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        {auto.kind === 'scheduled' ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem inset disabled={busy} onSelect={auto.cancel}>
              {t(
                'components.native-chat.usageLimitActions.cancelAt',
                "Don't continue at {{time}}",
                {
                  time: autoTime
                }
              )}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

type UsageLimitAutoContinueToolProps = {
  auto: NativeChatUsageLimitAutoContinueState
  autoTime: string | null
  ownResetTime?: string | null
  canAutoSwitch?: boolean
  /** The chat's agent, whose own automatic switching choice this follows. */
  agent?: string
  disabled?: boolean
  closing?: boolean
  portalOwnerId?: string
}

export function UsageLimitAutoContinueTool({
  auto,
  autoTime,
  ownResetTime = null,
  canAutoSwitch = false,
  agent,
  disabled = false,
  closing = false,
  portalOwnerId
}: UsageLimitAutoContinueToolProps): React.JSX.Element {
  const t = useTranslate()
  const { settingOn, resume, turnOn } = useTurnOnAutoContinue(auto, agent)
  if (canAutoSwitch) {
    return (
      <UsageLimitResumeMenuTool
        auto={auto}
        autoTime={autoTime}
        ownResetTime={ownResetTime}
        agent={agent}
        disabled={disabled}
        closing={closing}
        portalOwnerId={portalOwnerId}
      />
    )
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
  if (resume || (auto.kind === 'off' && !settingOn)) {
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
