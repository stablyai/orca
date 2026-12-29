import { MessageCircle, X } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, type ComponentProps } from 'react'
import { getEffectiveKeybindingsForAction } from '#shared/keybindings/effective'
import { isStartPageChatBinding } from '#shared/keybindings/window-shortcut-policy'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useElementSize } from '@/hooks/use-element-size'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import {
  formatShortcutKeyComboDetails,
  useShortcutKeyDetails
} from '@/lib/keyboard/useShortcutLabel'
import type { StartPageProjects } from '@/lib/workspace/creation/start-page-project-order'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  registerStartPageProjectPicker,
  START_PAGE_PROJECT_DIGITS,
  type StartPageProjectShortcut
} from '@/lib/workspace/creation/start-page-project-shortcut'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { MiddleEllipsisLabel } from '../run-target/MiddleEllipsisLabel'
import ProjectCombobox from './ProjectCombobox'
import { ProjectOptionMark } from './ProjectComboboxRow'
import { translateProjectOptionDetail } from './project-combobox-localized-copy'

type PickerProps = ComponentProps<typeof ProjectCombobox> & {
  projects?: StartPageProjects
  scope: string
  disabled: boolean
  chatSelected: boolean
  onChat?: () => void
}

function useCreateShortcuts() {
  const overrides = useAppStoreKey('keybindings')
  return useMemo(() => {
    const platform = getShortcutPlatform()
    const bindings = getEffectiveKeybindingsForAction('workspace.create', platform, overrides)
    const hints = formatShortcutKeyComboDetails('workspace.create', overrides)
    const chat = bindings.map((binding) => isStartPageChatBinding(binding, bindings, platform))
    return { chat: hints[chat.indexOf(true)], search: hints[chat.indexOf(false)] }
  }, [overrides])
}

function Shortcut({ keys, doubleTap }: { keys?: string[]; doubleTap?: boolean }) {
  return keys?.length ? <ShortcutKeyCombo keys={keys} doubleTap={doubleTap} size="chip" /> : null
}

export function StartPageProjectPicker({
  projects,
  disabled,
  chatSelected,
  onChat,
  scope,
  ...picker
}: PickerProps) {
  const t = useTranslate()
  const { ref, size } = useElementSize<HTMLFieldSetElement>()
  const openSearchRef = useRef<(() => void) | null>(null)
  const shortcuts = useCreateShortcuts()
  const modifiers = useShortcutKeyDetails('workspace.selectByIndex').keys.slice(0, -1)
  const width = size?.width ?? 0
  const ranked = projects?.ranked.length ? projects.ranked : picker.options
  // Budget for Chat and More independently of the current selection. Ctrl labels need more room.
  const mac = getShortcutPlatform() === 'darwin'
  const remaining = width - (onChat ? (mac ? 140 : 180) : 0) - (mac ? 128 : 148)
  const capacity = Math.floor(remaining / (mac ? 120 : 140))
  // A narrow row can move projects into More without changing their shortcuts.
  const numbered = ranked.slice(0, START_PAGE_PROJECT_DIGITS.length)
  const slots = numbered.slice(0, Math.max(1, capacity))
  const stacked = capacity < 1 && ranked.length > 0
  const selected = picker.value
  const outside =
    selected && !slots.some((option) => option.id === selected)
      ? picker.options.find((option) => option.id === selected)
      : undefined
  const visible = slots.map((option, index) =>
    outside && index === slots.length - 1 ? outside : option
  )
  const hidden = picker.options.length - visible.length
  const moreLabel = !picker.options.length
    ? t('auto.components.NewWorkspaceComposerCard.d6b0a96f32', 'Add project')
    : hidden > 0
      ? t('startPage.moreProjects', '+{{count}} more', { count: hidden })
      : t('appRail.more', 'More')
  function numberHint(id: string) {
    const index = numbered.findIndex((option) => option.id === id)
    return index !== -1 && modifiers.length ? (
      <Shortcut keys={[...modifiers, String(START_PAGE_PROJECT_DIGITS[index])]} />
    ) : null
  }
  function chat() {
    onChat?.()
    picker.onValueSelected?.()
  }
  function choose(id: string) {
    if (selected !== id) {
      picker.onValueChange(id)
    }
    picker.onValueSelected?.()
  }
  const handleShortcut = useLatestHandler((action: StartPageProjectShortcut) => {
    if (!openSearchRef.current || disabled) {
      return false
    }
    if (action === 'search' || action === 'chat-then-search') {
      if (action === 'chat-then-search') {
        onChat?.()
      }
      openSearchRef.current()
    } else if (action === 'chat') {
      if (!onChat) {
        return false
      }
      chat()
    } else {
      const option = numbered[action - 1]
      if (!option) {
        return false
      }
      choose(option.id)
    }
    return true
  })
  const measured = width > 0
  useLayoutEffect(
    () => (measured ? registerStartPageProjectPicker(scope, handleShortcut) : undefined),
    [measured, scope, handleShortcut]
  )

  function handleNavigation(event: React.KeyboardEvent<HTMLFieldSetElement>) {
    const { key, target, currentTarget } = event
    if (
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !key.startsWith('Arrow')
    ) {
      return
    }
    // Search and its submenu bubble through the fieldset from a portal.
    if (!(target instanceof HTMLButtonElement) || !currentTarget.contains(target)) {
      return
    }
    if (key === 'ArrowDown' && target.hasAttribute('data-project-combobox-root')) {
      event.preventDefault()
      openSearchRef.current?.()
      return
    }
    const buttons = Array.from(currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
    const index = buttons.indexOf(target)
    let next: HTMLButtonElement | undefined
    if (key === 'ArrowRight') {
      next = buttons[(index + 1) % buttons.length]
    } else if (key === 'ArrowLeft') {
      next = buttons.at(index - 1)
    } else if (stacked && onChat && key === 'ArrowUp' && index > 0) {
      next = buttons[0]
    } else if (stacked && onChat && key === 'ArrowDown' && index === 0) {
      next = buttons[1]
    }
    if (next) {
      event.preventDefault()
      next.focus()
    }
  }

  return (
    <fieldset
      ref={ref}
      disabled={disabled}
      onKeyDown={handleNavigation}
      data-contextual-tour-target="workspace-creation-project"
      className={cn('mb-2 flex min-w-0 items-center justify-center gap-1.5', stacked && 'flex-col')}
    >
      {onChat ? (
        <>
          <Button
            type="button"
            variant="choice-toggle-quiet"
            size="choice"
            aria-pressed={chatSelected}
            onClick={chat}
          >
            <MessageCircle className="size-3.5" />
            {t('agentPicker.surfaceChat', 'Chat')}
            <Shortcut {...shortcuts.chat} />
          </Button>
          {!stacked && ranked.length > 0 && <span className="mx-1 h-4 w-px shrink-0 bg-border" />}
        </>
      ) : null}
      <div className="flex min-w-0 max-w-full items-center justify-center gap-1.5">
        {visible.map((option, index) => {
          const current = option.id === selected
          const clear = current && onChat
          const hint = numberHint(option.id)
          return (
            <Tooltip key={slots[index].id}>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="choice-toggle"
                  size="choice"
                  aria-pressed={current}
                  aria-label={
                    clear
                      ? `${t('startPage.clearProject', 'Work without a project')} · ${option.displayName}`
                      : option.displayName
                  }
                  onClick={() => (clear ? chat() : choose(option.id))}
                  className={cn(
                    'max-w-56 shrink',
                    mac ? 'min-w-28' : 'min-w-32',
                    slots.length === 1 && hidden > 0 && 'w-44'
                  )}
                >
                  <ProjectOptionMark option={option} />
                  <span className="relative min-w-0 flex-auto truncate">
                    {/* Keep the slot's width when a longer search result takes its place. */}
                    <span aria-hidden="true" className="invisible inline-block min-w-12">
                      {slots[index].displayName}
                    </span>
                    <span className="absolute inset-0 flex">
                      <MiddleEllipsisLabel text={option.displayName} />
                    </span>
                  </span>
                  <span className="grid shrink-0 place-items-center">
                    <span
                      className={cn(
                        'col-start-1 row-start-1 flex tabular-nums',
                        (clear || !hint) && 'invisible'
                      )}
                    >
                      {hint ?? numberHint(slots[index].id)}
                    </span>
                    {onChat ? (
                      <X
                        className={cn('col-start-1 row-start-1 size-3.5', !clear && 'invisible')}
                      />
                    ) : null}
                  </span>
                </Button>
              </TooltipTrigger>
              <TooltipContent side={stacked ? 'bottom' : 'top'} className="max-w-96 break-all">
                <div className="font-medium">{option.displayName}</div>
                {translateProjectOptionDetail(option.detail)}
              </TooltipContent>
            </Tooltip>
          )
        })}
        <ProjectCombobox
          {...picker}
          openSearchRef={openSearchRef}
          menuTrigger={{
            recentIds: projects?.recentIds,
            onChat: onChat ? chat : undefined,
            chatSelected,
            label: moreLabel,
            shortcut: (id) => (id === null ? <Shortcut {...shortcuts.chat} /> : numberHint(id)),
            searchHint: <Shortcut {...shortcuts.search} />
          }}
        />
      </div>
    </fieldset>
  )
}
