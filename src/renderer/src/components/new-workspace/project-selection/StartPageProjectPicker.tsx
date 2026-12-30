import { MessageCircle } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { ProjectOptionMark } from './ProjectComboboxRow'
import { useLayoutEffect, useMemo, useRef, type ComponentProps } from 'react'
import { getEffectiveKeybindingsForAction } from '#shared/keybindings/effective'
import { isStartPageChatBinding } from '#shared/keybindings/window-shortcut-policy'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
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
import ProjectCombobox from './ProjectCombobox'

type PickerProps = ComponentProps<typeof ProjectCombobox> & {
  projects?: StartPageProjects
  scope: string
  disabled: boolean
  chatSelected: boolean
  onChat?: () => void
  onNewChat?: () => void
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
  onNewChat = onChat,
  scope,
  ...picker
}: PickerProps) {
  const t = useTranslate()
  const selected = picker.options.find((option) => option.id === picker.value)
  const label = chatSelected
    ? t('agentPicker.surfaceChat', 'Chat')
    : (selected?.displayName ??
      (picker.options.length
        ? t('auto.components.new.workspace.ProjectCombobox.label', 'Project')
        : t('auto.components.NewWorkspaceComposerCard.d6b0a96f32', 'Add project')))
  const openSearchRef = useRef<(() => void) | null>(null)
  const shortcuts = useCreateShortcuts()
  const modifiers = useShortcutKeyDetails('workspace.selectByIndex').keys.slice(0, -1)
  const ranked = projects?.ranked.length ? projects.ranked : picker.options
  const numbered = ranked.slice(0, START_PAGE_PROJECT_DIGITS.length)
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
    if (picker.value !== id) {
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
      if (!onNewChat) {
        return false
      }
      onNewChat()
      picker.onValueSelected?.()
    } else {
      const option = numbered[action - 1]
      if (!option) {
        return false
      }
      choose(option.id)
    }
    return true
  })
  useLayoutEffect(
    () => registerStartPageProjectPicker(scope, handleShortcut),
    [scope, handleShortcut]
  )

  return (
    <fieldset
      className="contents"
      disabled={disabled}
      onKeyDown={(event) => {
        if (
          event.key === 'ArrowDown' &&
          event.target instanceof HTMLButtonElement &&
          event.currentTarget.contains(event.target)
        ) {
          event.preventDefault()
          openSearchRef.current?.()
        }
      }}
    >
      <ProjectCombobox
        {...picker}
        openSearchRef={openSearchRef}
        menuTrigger={{
          recentIds: projects?.recentIds,
          onChat: onChat ? chat : undefined,
          chatSelected,
          shortcut: (id) => (id === null ? <Shortcut {...shortcuts.chat} /> : numberHint(id)),
          label,
          content: (
            <>
              {chatSelected ? (
                <MessageCircle className="size-3.5" />
              ) : selected ? (
                <ProjectOptionMark option={selected} />
              ) : null}
              <span className="max-w-56 truncate">{label}</span>
              <Shortcut {...shortcuts.search} />
            </>
          )
        }}
      />
    </fieldset>
  )
}
