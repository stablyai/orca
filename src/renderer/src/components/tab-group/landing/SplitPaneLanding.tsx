import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'
import { shallow } from '@/store/shallow'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useCallback, useRef, useState } from 'react'
import { FilePlus, Globe, Smartphone, TerminalSquare, X } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useAppStore } from '../../../store/index'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useTranslate } from '@/i18n/use-translate'
import {
  ensureClientCreationActionAllowed,
  showClientCreationActionError
} from '@/lib/workspace/creation/surface-policy/client-creation-action-error'
import { openNewTerminalTabInWorkspace } from '@/store/terminals/tabs/creation/terminal-active-workspace-creation'
import { getWorkspaceClientCreationActionPolicy } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import { openMobileEmulatorTab } from '@/lib/simulator/launch/open-mobile-emulator-tab'
import {
  ensureSimulatorTab,
  getSimulatorTabForWorktree
} from '@/lib/simulator/tabs/ensure-simulator-tab'
import { useFileListWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { useMeasuredWidth } from '@/components/right-sidebar/layout/right-sidebar-measured-width'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { LandingAgentResults, LandingDefaultAgentItem } from './split-pane-landing-agents'
import { LandingFileResults } from './split-pane-landing-files'
import { LandingItemShortcut, landingQueryMatches } from './split-pane-landing-item'
import { PaneCard } from '../panel/PaneCard'
import { keepFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'

/** Fills an empty split pane so the user picks what opens there; each action creates into this group. */
export function SplitPaneLanding({
  worktreeId,
  groupId,
  autoFocus,
  onClosePane,
  header
}: {
  worktreeId: string
  groupId: string
  autoFocus: boolean
  /** Absent when this is the workspace's only pane. */
  onClosePane: (() => void) | undefined
  /** Context shown above the card, e.g. that this workspace's tabs are in other windows. */
  header?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const closePaneLabel = t('components.tabGroup.splitPaneLanding.closePane', 'Close pane')

  return (
    <PaneCard className="absolute inset-0" surfaceClassName="bg-background">
      <div className="order-2 min-h-0 flex-1 overflow-auto scrollbar-sleek">
        <div
          className={
            onClosePane
              ? 'flex min-h-full w-full flex-col items-center justify-center gap-6 px-4 pt-4 pb-10'
              : 'flex min-h-full w-full flex-col items-center justify-center gap-6 px-4 py-10'
          }
        >
          {header}
          <LandingChooser
            worktreeId={worktreeId}
            groupId={groupId}
            autoFocus={autoFocus}
            requireEmptyGroup
          />
        </div>
      </div>
      {onClosePane ? (
        <div className="order-1 flex h-6 shrink-0 items-center justify-end pr-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted-inset"
                size="icon-xs"
                aria-label={closePaneLabel}
                // Why: focusing this pane first would hand focus to its sibling, not the pane the user was in.
                {...keepFocusPressProps}
                onClick={onClosePane}
                // Why: guard IME composition and key repeats so Enter/Space closes once.
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    if (isImeCompositionKeyDown(event)) {
                      event.stopPropagation()
                      return
                    }
                    event.preventDefault()
                    event.stopPropagation()
                    if (!event.repeat) {
                      onClosePane()
                    }
                  }
                }}
              >
                <X className="size-3" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom" align="end" sideOffset={4}>
              {closePaneLabel}
            </TooltipContent>
          </Tooltip>
        </div>
      ) : null}
    </PaneCard>
  )
}

/** The searchable list of what can open in `groupId`: agents, terminal, browser, markdown, files. */
export function LandingChooser({
  worktreeId,
  groupId,
  autoFocus,
  requireEmptyGroup,
  isCurrent,
  isFilePickCurrent,
  onPicked
}: {
  worktreeId: string
  groupId: string
  autoFocus: boolean
  /** A split's chooser drops a late default-agent launch once something else filled its pane. */
  requireEmptyGroup: boolean
  /** A dialog's chooser drops a pending default agent once it closes. */
  isCurrent?: () => boolean
  /** A dialog's chooser drops a pending file once it is dismissed or replaced. */
  isFilePickCurrent?: () => boolean
  /** Gets the tab id when the pick was an editor already showing in the group. */
  onPicked?: (mountedEditorTabId?: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const listRef = useRef<HTMLDivElement>(null)
  const [selected, setSelected] = useState('default-agent')
  const selectionDuringGestureRef = useRef(selected)
  const [agentPickerOpen, setAgentPickerOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  // Why: a highlight the user moved since the last query is their choice; late results must not take it back.
  const highlightMovedRef = useRef(false)
  // Why: the full placeholder clips once a narrow card is focused; a placeholder can't follow a container query, so measure.
  const [narrowCard, setNarrowCard] = useState(false)
  const measureCard = useMeasuredWidth(
    useCallback(
      (width: number | null) => setNarrowCard(width !== null && width < NARROW_CARD_WIDTH),
      []
    )
  )
  const worktreePath = workspaceFileRoot(useFileListWorktree(worktreeId))
  // Why: paired web clients without host streaming hide these, as the tab bar's + menu does.
  const [browserEnabled, emulatorEnabled] = useAppStoreWithHostStatuses((state, statuses) => {
    const policy = getWorkspaceClientCreationActionPolicy(state, worktreeId, statuses)
    return [
      policy['managed-browser'].state === 'enabled',
      state.settings?.mobileEmulatorEnabled !== false &&
        policy['mobile-emulator'].state === 'enabled'
    ] as const
  }, shallow)
  const terminalShortcut = useOptionalShortcutLabel('tab.newTerminal')
  const browserShortcut = useOptionalShortcutLabel('tab.newBrowser')
  const markdownShortcut = useOptionalShortcutLabel('tab.newMarkdown')
  const emulatorShortcut = useOptionalShortcutLabel('tab.newSimulator')

  const openTerminal = (): void => {
    void openNewTerminalTabInWorkspace(useAppStore.getState, worktreeId, groupId).catch(
      showClientCreationActionError
    )
  }
  const openBrowser = (): void => {
    if (!ensureClientCreationActionAllowed(worktreeId, 'managed-browser')) {
      return
    }
    void useAppStore
      .getState()
      .openNewBrowserTabInActiveWorkspace(groupId)
      .catch(showClientCreationActionError)
  }
  const openMarkdown = (): void => {
    void useAppStore
      .getState()
      .openNewMarkdownInActiveWorkspace(groupId)
      .catch(showClientCreationActionError)
  }
  const openEmulator = (): void => {
    // A workspace has one emulator; the + menu brings an existing one forward the same way.
    if (getSimulatorTabForWorktree(worktreeId)) {
      if (ensureSimulatorTab(worktreeId, { surfacePane: true })) {
        onPicked?.()
      }
      return
    }
    void openMobileEmulatorTab(worktreeId, {
      targetGroupId: groupId,
      placement: requireEmptyGroup ? undefined : 'activeGroup'
    }).catch(showClientCreationActionError)
  }

  const actions: LandingAction[] = [
    {
      id: 'terminal',
      icon: TerminalSquare,
      label: t('components.tabGroup.splitPaneLanding.terminal', 'Terminal'),
      shortcut: terminalShortcut,
      onSelect: openTerminal
    },
    browserEnabled
      ? {
          id: 'browser',
          icon: Globe,
          label: t('components.tabGroup.splitPaneLanding.browser', 'Browser'),
          shortcut: browserShortcut,
          onSelect: openBrowser
        }
      : null,
    {
      id: 'markdown',
      icon: FilePlus,
      label: t('components.tabGroup.splitPaneLanding.markdown', 'Markdown'),
      shortcut: markdownShortcut,
      onSelect: openMarkdown
    },
    emulatorEnabled
      ? {
          id: 'emulator',
          icon: Smartphone,
          label: t('components.tabGroup.splitPaneLanding.mobileEmulator', 'Mobile emulator'),
          shortcut: emulatorShortcut,
          onSelect: openEmulator
        }
      : null
  ].filter(
    (action): action is LandingAction => action !== null && landingQueryMatches(action.label, query)
  )
  const searching = query.trim() !== ''
  const searchLabel = t(
    'components.tabGroup.splitPaneLanding.searchAgentsAndFiles',
    'Search agents and files'
  )

  const changeSelected = (next: string): void => {
    // Why: cmdk falls back to the first row when the highlighted row unmounts; the user's pick is gone, so late rows lead again.
    if (highlightMovedRef.current && !listHasRow(listRef.current, selected)) {
      highlightMovedRef.current = false
    }
    selectionDuringGestureRef.current = next
    setSelected(next)
  }

  const recordHighlightMove = (): void => {
    if (selectionDuringGestureRef.current !== selected) {
      highlightMovedRef.current = true
    }
  }

  const changeQuery = (next: string): void => {
    highlightMovedRef.current = false
    setQuery(next)
  }

  // Why: cmdk keeps its value when rows mount later, so a fast Enter would open a row the user never saw highlighted.
  const highlightFirstRow = (): void => {
    if (highlightMovedRef.current) {
      return
    }
    const first = listRef.current?.querySelector<HTMLElement>(
      '[cmdk-item]:not([aria-disabled="true"])'
    )
    if (first?.dataset.value) {
      setSelected(first.dataset.value)
    }
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowRight' && query === '' && selected === 'default-agent') {
      event.preventDefault()
      setAgentPickerOpen(true)
    } else if (event.key === 'Escape' && query !== '') {
      event.preventDefault()
      changeQuery('')
    } else if (movesLandingHighlight(event)) {
      selectionDuringGestureRef.current = selected
    }
  }

  return (
    <div
      ref={measureCard}
      className="split-pane-landing @container w-full max-w-[380px]"
      onKeyDown={(event) => {
        // cmdk changes selection after the Command key handler, before this event bubbles here.
        if (
          movesLandingHighlight(event) &&
          event.target instanceof Element &&
          event.target.closest('[data-slot="command"]')
        ) {
          recordHighlightMove()
        }
      }}
    >
      <Command
        density="card"
        label={searchLabel}
        shouldFilter={false}
        loop
        value={selected}
        onValueChange={changeSelected}
        onKeyDown={onKeyDown}
        className="h-auto overflow-hidden"
      >
        <CommandInput
          ref={inputRef}
          autoFocus={autoFocus}
          value={query}
          onValueChange={changeQuery}
          placeholder={
            narrowCard
              ? t('components.tabGroup.splitPaneLanding.searchShort', 'Search')
              : searchLabel
          }
        />
        <CommandList
          ref={listRef}
          data-focus-behavior="page"
          onPointerMoveCapture={() => {
            selectionDuringGestureRef.current = selected
          }}
          onPointerMove={recordHighlightMove}
        >
          <CommandEmpty>
            {t('components.tabGroup.splitPaneLanding.noMatches', 'No matches')}
          </CommandEmpty>
          {searching ? (
            <LandingAgentResults
              worktreeId={worktreeId}
              groupId={groupId}
              query={query}
              onResultsChange={highlightFirstRow}
            />
          ) : null}
          {!searching || actions.length > 0 ? (
            <CommandGroup
              heading={searching ? t('components.tabGroup.splitPaneLanding.new', 'New') : undefined}
            >
              {searching ? null : (
                <LandingDefaultAgentItem
                  worktreeId={worktreeId}
                  groupId={groupId}
                  pickerOpen={agentPickerOpen}
                  onPickerOpenChange={setAgentPickerOpen}
                  onPickerClosed={() => inputRef.current?.focus()}
                  requireEmptyGroup={requireEmptyGroup}
                  isCurrent={isCurrent}
                />
              )}
              {actions.map((action) => (
                <CommandItem
                  key={action.id}
                  value={action.id}
                  selection="palette"
                  onSelect={action.onSelect}
                >
                  <action.icon className="text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{action.label}</span>
                  <LandingItemShortcut label={action.shortcut} />
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}
          {worktreePath ? (
            <LandingFileResults
              targetGroupId={requireEmptyGroup ? undefined : groupId}
              isCurrent={isFilePickCurrent}
              onPicked={onPicked}
              worktreeId={worktreeId}
              worktreePath={worktreePath}
              query={query}
              onResultsChange={highlightFirstRow}
            />
          ) : null}
        </CommandList>
      </Command>
    </div>
  )
}

/** Focused placeholders do not ellipsize in Chromium. */
const NARROW_CARD_WIDTH = 300

type LandingAction = {
  id: string
  icon: LucideIcon
  label: string
  shortcut: string | null
  onSelect: () => void
}

function listHasRow(list: HTMLElement | null, value: string): boolean {
  return Array.from(list?.querySelectorAll<HTMLElement>('[cmdk-item]') ?? []).some(
    (row) => row.dataset.value === value
  )
}

/** The keys cmdk moves its highlight with (vim bindings included). */
function movesLandingHighlight(event: React.KeyboardEvent): boolean {
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    return true
  }
  return event.ctrlKey && ['n', 'j', 'p', 'k'].includes(event.key)
}
