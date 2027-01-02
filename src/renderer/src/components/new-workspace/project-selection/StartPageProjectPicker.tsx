import { DndContext } from '@dnd-kit/core'
import { MessageCircle } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, type ComponentProps } from 'react'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { getEffectiveKeybindingsForAction } from '#shared/keybindings/effective'
import { isStartPageChatBinding } from '#shared/keybindings/window-shortcut-policy'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import {
  formatShortcutKeyComboDetails,
  useShortcutKeyDetails,
  type ShortcutKeyComboDetails
} from '@/lib/keyboard/useShortcutLabel'
import { pinnedProjectsFirst, toggleProjectPin } from '@/lib/workspace/creation/pinned-projects'
import type { StartPageProjects } from '@/lib/workspace/creation/start-page-project-order'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  registerStartPageProjectPicker,
  START_PAGE_PROJECT_DIGITS,
  type StartPageProjectShortcut
} from '@/lib/workspace/creation/start-page-project-shortcut'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import ProjectCombobox from './ProjectCombobox'
import { StartPageChatChip } from './StartPageChatChip'
import { StartPageProjectChip } from './StartPageProjectChip'
import { ProjectRowDivider, StartPageProjectRowSizer } from './StartPageProjectRowSizer'
import { HeldShortcutBadge, StartPageShortcut } from './StartPageProjectShortcuts'
import { useProjectChipDrag } from './use-project-chip-drag'
import { pinsAfterRowKey } from './use-project-pins'
import { PROJECT_ROW_ITEM, PROJECT_ROW_MORE } from './project-row-animation'
import { useProjectRowMotion } from './use-project-row-motion'
import { fittingProjectCount, shownProjectIds, useProjectRowSizes } from './use-project-row-sizes'
import { useShortcutModifierHeld } from './use-shortcut-modifier-held'

type PickerProps = ComponentProps<typeof ProjectCombobox> & {
  projects?: StartPageProjects
  pinnedProject?: StartPageProjects['ranked'][number] | null
  scope: string
  disabled: boolean
  chatSelected: boolean
  onChat?: () => void
  onNewChat?: () => void
  onManageProject: (repoId: string, hostId: ExecutionHostId) => void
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

function navigateProjectRow(event: React.KeyboardEvent<HTMLFieldSetElement>, stackedChat: boolean) {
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
    target.click()
    return
  }
  const buttons = Array.from(
    currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled:not([data-project-pin])')
  ).filter((button) => !button.closest('[inert]'))
  const index = buttons.indexOf(target)
  let next: HTMLButtonElement | undefined
  if (key === 'ArrowRight') {
    next = buttons[(index + 1) % buttons.length]
  } else if (key === 'ArrowLeft') {
    next = buttons.at(index - 1)
  } else if (stackedChat && key === 'ArrowUp' && index > 0) {
    next = buttons[0]
  } else if (stackedChat && key === 'ArrowDown' && index === 0) {
    next = buttons[1]
  }
  if (next) {
    event.preventDefault()
    next.focus()
  }
}

export function StartPageProjectPicker({
  projects,
  pinnedProject,
  disabled,
  chatSelected,
  onChat,
  onNewChat = onChat,
  onManageProject,
  scope,
  ...picker
}: PickerProps) {
  const t = useTranslate()
  const openSearchRef = useRef<(() => void) | null>(null)
  const shortcuts = useCreateShortcuts()
  const indexShortcut = useShortcutKeyDetails('workspace.selectByIndex')
  const modifiers = indexShortcut.keys.slice(0, -1)
  const overrides = useAppStoreKey('keybindings')
  const held = useShortcutModifierHeld(
    getEffectiveKeybindingsForAction('workspace.selectByIndex', getShortcutPlatform(), overrides)[0]
  )
  const pinnedIds = useAppStoreKey('pinnedProjectIds')
  const unpinnedOrder = projects?.ranked.length ? projects.ranked : picker.options
  const selected = picker.value
  const numberedWith = (pins: readonly string[]) =>
    pinnedProjectsFirst(unpinnedOrder, pins).slice(0, START_PAGE_PROJECT_DIGITS.length)
  // A narrow row can move projects into More without changing their shortcuts.
  const numbered = numberedWith(pinnedIds)
  const selectedOption = picker.options.find((option) => option.id === selected)
  const sized =
    selectedOption && !numbered.some((option) => option.id === selected)
      ? [...numbered, selectedOption]
      : numbered
  const { rowRef, sizerRef, sizes } = useProjectRowSizes(
    JSON.stringify([Boolean(onChat), ...sized.map((option) => [option.id, option.displayName])])
  )
  const onlyProject = pinnedProject && pinnedProject.id === selected ? pinnedProject : null
  const shownWith = (pins: readonly string[]): string[] => {
    const ids = numberedWith(pins).map((option) => option.id)
    const known = selectedOption ? selectedOption.id : null
    return shownProjectIds(ids, sizes ? fittingProjectCount(sizes, ids, known) : 1, known)
  }
  const shownIds = onlyProject ? [onlyProject.id] : shownWith(pinnedIds)
  const visible = shownIds.flatMap(
    (id) => (id === onlyProject?.id ? onlyProject : sized.find((option) => option.id === id)) ?? []
  )
  const stacked =
    sizes !== null &&
    unpinnedOrder.length > 0 &&
    sizes.fixed + sizes.gap + sizes.smallest > sizes.available
  const hidden = picker.options.length - visible.length
  const moreLabel = !picker.options.length
    ? t('auto.components.NewWorkspaceComposerCard.d6b0a96f32', 'Add project')
    : hidden > 0
      ? t('startPage.moreProjects', '+{{count}} more', { count: hidden })
      : t('appRail.more', 'More')
  const { leavingRef, capture } = useProjectRowMotion(rowRef)
  const chipsRef = useRef<HTMLDivElement>(null)
  const { preview, context } = useProjectChipDrag({
    shownIds,
    gap: sizes?.gap ?? 0,
    chipsRef,
    unpinnedIndex: (id) => {
      const pins = pinnedIds.filter((pinned) => pinned !== id)
      const after = shownWith(pins).filter((shown) => !pins.includes(shown))
      const index = after.indexOf(id)
      return index === -1 ? null : index
    },
    onBeforeDrop: capture
  })
  function numberShortcut(id: string) {
    const index = numbered.findIndex((option) => option.id === id)
    return index !== -1 && modifiers.length
      ? { keys: [...modifiers, String(START_PAGE_PROJECT_DIGITS[index])], doubleTap: false }
      : undefined
  }
  const heldBadge = (shortcut: ShortcutKeyComboDetails | undefined) => (
    <HeldShortcutBadge shortcut={shortcut} heldKeys={modifiers} shown={held && !preview} />
  )
  function togglePin(id: string) {
    appStoreActions.setPinnedProjectIds(toggleProjectPin(pinnedIds, id))
  }
  function handlePinKey(event: React.KeyboardEvent<HTMLElement>): void {
    const chip = event.target instanceof Element && event.target.closest(`[${PROJECT_ROW_ITEM}]`)
    const id = chip && event.currentTarget.contains(chip) ? chip.getAttribute(PROJECT_ROW_ITEM) : ''
    const pins =
      id && shownIds.includes(id) ? pinsAfterRowKey(event, id, pinnedIds, shownIds) : null
    if (pins) {
      event.preventDefault()
      appStoreActions.setPinnedProjectIds(pins)
    }
  }
  function chat() {
    onChat?.()
    picker.onValueSelected?.()
  }
  function choose(id: string) {
    if (selected !== id) {
      capture(id)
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
  const measured = sizes !== null
  useLayoutEffect(
    () => (measured ? registerStartPageProjectPicker(scope, handleShortcut) : undefined),
    [measured, scope, handleShortcut]
  )

  const chatContent = (
    <>
      <MessageCircle className="size-3.5" />
      {t('agentPicker.surfaceChat', 'Chat')}
    </>
  )

  return (
    <fieldset
      ref={rowRef}
      disabled={disabled}
      onKeyDown={(event) => {
        // This Escape ends the drag; unclaimed, it would also leave the page.
        if (preview && event.key === 'Escape') {
          event.preventDefault()
        }
        handlePinKey(event)
        navigateProjectRow(event, stacked && Boolean(onChat))
      }}
      data-contextual-tour-target="workspace-creation-project"
      className={cn(
        'relative mb-2 flex min-w-0 items-center justify-center gap-1.5',
        stacked && 'flex-col'
      )}
    >
      <StartPageProjectRowSizer
        sizerRef={sizerRef}
        chat={onChat ? chatContent : null}
        options={sized}
        more={t('startPage.moreProjects', '+{{count}} more', { count: picker.options.length })}
      />
      {onChat ? (
        <>
          <StartPageChatChip
            selected={chatSelected}
            shortcut={<StartPageShortcut {...shortcuts.chat} size="compact" />}
            badge={heldBadge(shortcuts.chat)}
            onChoose={chat}
          >
            {chatContent}
          </StartPageChatChip>
          {!stacked && unpinnedOrder.length > 0 && (
            <span {...{ [PROJECT_ROW_ITEM]: 'divider' }} className="flex shrink-0">
              <ProjectRowDivider />
            </span>
          )}
        </>
      ) : null}
      <DndContext {...context} accessibility={{ container: document.body }}>
        <div
          ref={chipsRef}
          className="relative flex min-w-0 max-w-full items-center justify-center gap-1.5"
        >
          {preview?.pinZone ? (
            <span
              className="pointer-events-none absolute -inset-y-1 rounded-lg bg-foreground/10 transition-[left,width] duration-200 motion-reduce:transition-none"
              style={{ left: preview.pinZone.left - 4, width: preview.pinZone.width + 8 }}
            />
          ) : null}
          {preview?.slot ? (
            <span
              className="pointer-events-none absolute inset-y-0 rounded-md bg-foreground/10 transition-[left,width] duration-200 motion-reduce:transition-none"
              style={preview.slot}
            />
          ) : null}
          {visible.map((option) => {
            const repo = option.kind === 'project' ? option.repo : undefined
            const shortcut = numberShortcut(option.id)
            return (
              <StartPageProjectChip
                key={option.id}
                option={option}
                current={option.id === selected}
                pinned={pinnedIds.includes(option.id)}
                disabled={disabled}
                stacked={stacked}
                draggable={!onlyProject}
                preview={preview}
                shortcut={<StartPageShortcut {...shortcut} size="compact" />}
                badge={heldBadge(shortcut)}
                onChoose={() => choose(option.id)}
                onTogglePin={() => togglePin(option.id)}
                onManage={repo && (() => onManageProject(repo.id, getRepoExecutionHostId(repo)))}
              />
            )
          })}
          <span {...{ [PROJECT_ROW_ITEM]: PROJECT_ROW_MORE }} className="relative flex shrink-0">
            <ProjectCombobox
              {...picker}
              openSearchRef={openSearchRef}
              menuTrigger={{
                recentIds: projects?.recentIds,
                onChat: onChat ? chat : undefined,
                chatSelected,
                label: moreLabel,
                shortcut: (id) => (
                  <StartPageShortcut {...(id === null ? shortcuts.chat : numberShortcut(id))} />
                ),
                searchHint: <StartPageShortcut {...shortcuts.search} size="compact" />
              }}
            />
            {heldBadge(shortcuts.search)}
            {preview?.wasPinned && preview.leavesRow ? (
              <span className="pointer-events-none absolute inset-0 rounded-md border border-dashed border-ring bg-foreground/10" />
            ) : null}
          </span>
        </div>
      </DndContext>
      <span
        ref={leavingRef}
        aria-hidden="true"
        inert
        className="pointer-events-none absolute inset-0 z-10"
      />
    </fieldset>
  )
}
