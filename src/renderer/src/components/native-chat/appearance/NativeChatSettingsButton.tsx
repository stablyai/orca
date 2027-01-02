import { useRef, useState } from 'react'
import type { Translate } from '@/i18n/use-translate'
import type { PaneHeaderAction } from '@/components/pane-header/PaneHeaderButtons'
import { Minus, Plus, RotateCcw, Settings } from 'lucide-react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { formatPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useTranslate } from '@/i18n/use-translate'
import {
  DEFAULT_NATIVE_CHAT_FONT_SIZE,
  MAX_NATIVE_CHAT_FONT_SIZE,
  MIN_NATIVE_CHAT_FONT_SIZE,
  resolveNativeChatAppearanceSettings,
  resolveNativeChatFontSizes
} from '#shared/native-chat/settings/native-chat-appearance-settings'
import { Button } from '../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuTrigger
} from '../../ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import {
  chatTerminalControlledHint,
  getChatWidthOptions
} from '../../settings/appearance/chat/chat-appearance-search'
import { withWindowNativeChatFontSize } from './native-chat-appearance-style'
import { writeNativeChatAppearance } from './native-chat-appearance-write'
import { writeNativeChatFontSize } from './native-chat-font-size-write'

// Mounted only while the menu is open so closed pane headers hold no settings subscriptions.
function NativeChatSettingsMenuItems(): React.JSX.Element {
  const t = useTranslate()
  const { nativeChatAppearance, windowNativeChatFontSize, terminalFontSize, keybindings } =
    useAppStoreFields(
      ['settings', 'nativeChatFontSize', 'keybindings'],
      useShallow((state) => ({
        nativeChatAppearance: state.settings?.nativeChatAppearance,
        windowNativeChatFontSize: state.nativeChatFontSize,
        terminalFontSize: state.settings?.nativeChatAppearance?.matchTerminalInterface
          ? state.settings.terminalFontSize
          : undefined,
        keybindings: state.keybindings
      }))
    )
  const effectiveAppearance = withWindowNativeChatFontSize(
    nativeChatAppearance,
    windowNativeChatFontSize
  )
  const { width } = resolveNativeChatAppearanceSettings(effectiveAppearance)
  const { fontSize, matching } = resolveNativeChatFontSizes({
    nativeChatAppearance: effectiveAppearance,
    terminalFontSize
  })
  const increaseShortcut = formatPrimaryShortcutLabel('zoom.in', keybindings)
  const decreaseShortcut = formatPrimaryShortcutLabel('zoom.out', keybindings)
  const resetShortcut = formatPrimaryShortcutLabel('zoom.reset', keybindings)
  const keepOpenAndStep =
    (action: 'increase' | 'decrease' | 'reset') =>
    (event: Event): void => {
      event.preventDefault()
      void writeNativeChatFontSize(action)
    }

  return (
    <>
      <DropdownMenuLabel>
        <span className="flex items-center justify-between gap-4">
          <span>{t('settings.appearance.chat.textSize', 'Text size')}</span>
          <span className="font-normal tabular-nums text-muted-foreground">
            {fontSize} {t('settings.appearance.chat.pixels', 'px')}
          </span>
        </span>
      </DropdownMenuLabel>
      <DropdownMenuItem
        disabled={matching || fontSize >= MAX_NATIVE_CHAT_FONT_SIZE}
        onSelect={keepOpenAndStep('increase')}
      >
        <Plus className="size-3.5" />
        <span>{t('settings.terminal.fontSize.increase', 'Increase font size')}</span>
        {increaseShortcut ? <DropdownMenuShortcut>{increaseShortcut}</DropdownMenuShortcut> : null}
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={matching || fontSize <= MIN_NATIVE_CHAT_FONT_SIZE}
        onSelect={keepOpenAndStep('decrease')}
      >
        <Minus className="size-3.5" />
        <span>{t('settings.terminal.fontSize.decrease', 'Decrease font size')}</span>
        {decreaseShortcut ? <DropdownMenuShortcut>{decreaseShortcut}</DropdownMenuShortcut> : null}
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={matching || fontSize === DEFAULT_NATIVE_CHAT_FONT_SIZE}
        onSelect={keepOpenAndStep('reset')}
      >
        <RotateCcw className="size-3.5" />
        <span>{t('settings.appearance.chat.reset', 'Reset')}</span>
        {resetShortcut ? <DropdownMenuShortcut>{resetShortcut}</DropdownMenuShortcut> : null}
      </DropdownMenuItem>
      {matching ? (
        <p className="px-2 py-1 text-2xs text-muted-foreground">{chatTerminalControlledHint(t)}</p>
      ) : null}
      <DropdownMenuSeparator />
      <DropdownMenuLabel>{t('settings.appearance.chat.width', 'Width')}</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={width}>
        {getChatWidthOptions(t).map((option) => (
          <DropdownMenuRadioItem
            indicator="check"
            key={option.value}
            value={option.value}
            onSelect={() => {
              void writeNativeChatAppearance((current) => ({ ...current, width: option.value }))
            }}
          >
            {option.label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </>
  )
}

export function NativeChatSettingsButton(): React.JSX.Element {
  const t = useTranslate()
  const label = t('components.native-chat.settings', 'Chat settings')

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="pane-title"
              size="icon-xs"
              aria-label={label}
              onClick={(event) => event.stopPropagation()}
            >
              <Settings className="size-3" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
        <NativeChatSettingsMenuItems />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ChatSettingsSubmenu({ label }: { label: string }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLDivElement>(null)
  return (
    <DropdownMenuSub open={open} onOpenChange={setOpen}>
      <DropdownMenuSubTrigger ref={trigger}>
        <Settings />
        {label}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent
        aria-label={label}
        sideOffset={5}
        collisionPadding={8}
        skipOpenAnimation
        scrollable
        onEscapeKeyDown={(event) => {
          event.preventDefault()
          setOpen(false)
          trigger.current?.focus({ preventScroll: true })
        }}
      >
        <NativeChatSettingsMenuItems />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

export function chatSettingsAction(t: Translate): PaneHeaderAction {
  const label = t('components.native-chat.settings', 'Chat settings')
  return {
    id: 'chat_settings',
    label,
    icon: <Settings />,
    render: (menu) => (menu ? <ChatSettingsSubmenu label={label} /> : <NativeChatSettingsButton />)
  }
}
