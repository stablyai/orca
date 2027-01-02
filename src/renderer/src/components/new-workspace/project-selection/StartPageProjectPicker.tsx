import { ChevronDown, MessageCircle, X } from 'lucide-react'
import {
  useLayoutEffect,
  useMemo,
  useRef,
  type ComponentProps,
  type ReactNode,
  type RefObject
} from 'react'
import { getEffectiveKeybindingsForAction } from '#shared/keybindings/effective'
import { isStartPageChatBinding } from '#shared/keybindings/window-shortcut-policy'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import {
  formatShortcutKeyComboDetails,
  useShortcutKeyDetails
} from '@/lib/keyboard/useShortcutLabel'
import { pinnedProjectsFirst } from '@/lib/workspace/creation/pinned-projects'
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
import { useFittingProjectCount } from './use-fitting-project-count'

type PickerProps = ComponentProps<typeof ProjectCombobox> & {
  projects?: StartPageProjects
  pinnedProject?: StartPageProjects['ranked'][number] | null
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
  const buttons = Array.from(currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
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

function RowDivider() {
  return <span className="mx-1 h-4 w-px shrink-0 bg-border" />
}

/** The row at its natural width, unseen, so the shown chips never affect how many fit. */
function ProjectRowSizer({
  sizerRef,
  chat,
  options,
  numberHint,
  chipClass,
  smallestClass,
  more
}: {
  sizerRef: RefObject<HTMLDivElement | null>
  chat: ReactNode
  options: PickerProps['options']
  numberHint: (id: string) => ReactNode
  chipClass: string
  smallestClass: string
  more: ReactNode
}) {
  return (
    <div aria-hidden="true" className="invisible absolute inset-x-0 top-0 h-0 overflow-hidden">
      <div ref={sizerRef} className="flex w-max items-center gap-1.5">
        {chat ? (
          <span data-sizer="fixed" className="flex items-center gap-1.5">
            <Button asChild variant="choice-toggle-quiet" size="choice">
              <span>{chat}</span>
            </Button>
            <RowDivider />
          </span>
        ) : null}
        {options.map((option) => (
          <Button key={option.id} asChild variant="choice-toggle" size="choice">
            <span data-sizer="project" className={chipClass}>
              <ProjectOptionMark option={option} />
              <span className="min-w-12 flex-auto truncate">{option.displayName}</span>
              {numberHint(option.id)}
            </span>
          </Button>
        ))}
        <span data-sizer="smallest" className={smallestClass} />
        <Button asChild variant="choice-chip" size="xs">
          <span data-sizer="fixed">
            {more}
            <ChevronDown className="size-3.5" />
          </span>
        </Button>
      </div>
    </div>
  )
}

export function StartPageProjectPicker({
  projects,
  pinnedProject,
  disabled,
  chatSelected,
  onChat,
  onNewChat = onChat,
  scope,
  ...picker
}: PickerProps) {
  const t = useTranslate()
  const openSearchRef = useRef<(() => void) | null>(null)
  const shortcuts = useCreateShortcuts()
  const modifiers = useShortcutKeyDetails('workspace.selectByIndex').keys.slice(0, -1)
  const pinnedIds = useAppStoreKey('pinnedProjectIds')
  const unpinnedOrder = projects?.ranked.length ? projects.ranked : picker.options
  const ranked = pinnedProjectsFirst(unpinnedOrder, pinnedIds)
  const mac = getShortcutPlatform() === 'darwin'
  // A narrow row can move projects into More without changing their shortcuts.
  const numbered = ranked.slice(0, START_PAGE_PROJECT_DIGITS.length)
  const { rowRef, sizerRef, fit } = useFittingProjectCount(
    JSON.stringify([Boolean(onChat), ...numbered.map((option) => option.displayName)])
  )
  const slots =
    pinnedProject && pinnedProject.id === picker.value
      ? [pinnedProject]
      : numbered.slice(0, fit?.count ?? 1)
  const stacked = Boolean(fit?.stacked) && ranked.length > 0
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
  const measured = fit !== null
  useLayoutEffect(
    () => (measured ? registerStartPageProjectPicker(scope, handleShortcut) : undefined),
    [measured, scope, handleShortcut]
  )

  const chipClass = cn('max-w-48', mac ? 'min-w-28' : 'min-w-32')
  const chatContent = (
    <>
      <MessageCircle className="size-3.5" />
      {t('agentPicker.surfaceChat', 'Chat')}
      <Shortcut {...shortcuts.chat} />
    </>
  )

  return (
    <fieldset
      ref={rowRef}
      disabled={disabled}
      onKeyDown={(event) => navigateProjectRow(event, stacked && Boolean(onChat))}
      data-contextual-tour-target="workspace-creation-project"
      className={cn(
        'relative mb-2 flex min-w-0 items-center justify-center gap-1.5',
        stacked && 'flex-col'
      )}
    >
      <ProjectRowSizer
        sizerRef={sizerRef}
        chat={onChat ? chatContent : null}
        options={numbered}
        numberHint={numberHint}
        chipClass={chipClass}
        smallestClass={mac ? 'w-28' : 'w-32'}
        more={
          <>
            {t('startPage.moreProjects', '+{{count}} more', { count: picker.options.length })}
            <Shortcut {...shortcuts.search} />
          </>
        }
      />
      {onChat ? (
        <>
          <Button
            type="button"
            variant="choice-toggle-quiet"
            size="choice"
            aria-pressed={chatSelected}
            onClick={chat}
          >
            {chatContent}
          </Button>
          {!stacked && ranked.length > 0 && <RowDivider />}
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
                    'shrink',
                    chipClass,
                    stacked && 'min-w-0',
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
