import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import React, { useCallback, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { ChevronDown, Search, Check } from 'lucide-react'
import { isWithinAddProjectMenu } from '@/components/sidebar/project-admission/menu/add-project-menu-dom'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { NewWorkspaceProjectOption } from '@/lib/workspace/creation/new-workspace-project-options'
import { START_PAGE_PROJECT_DIGITS } from '@/lib/workspace/creation/start-page-project-shortcut'
import { useTranslate } from '@/i18n/use-translate'
import { getAmbiguousProjectOptionIds, projectComboboxSections } from './project-combobox-matching'
import {
  focusCascadedAddProjectMenuFirstItem,
  ProjectComboboxAddProjectOption,
  type ProjectComboboxAddProjectMenu
} from './ProjectComboboxAddProjectOption'
import { ChatOption, ProjectOptionMark, ProjectOptionRow } from './ProjectComboboxRow'
import { translateProjectOptionDetail } from './project-combobox-localized-copy'
import { useRecentProjectIds } from './use-recent-project-ids'
import { isWithinComboboxRoot, useTypeAheadCombobox } from '../type-ahead/use-type-ahead-combobox'
import {
  COMBOBOX_FIELD_SHELL,
  COMBOBOX_POPOVER_SURFACE
} from '../type-ahead/type-ahead-combobox-styles'

type ProjectComboboxProps = {
  options: readonly NewWorkspaceProjectOption[]
  value: string | null
  onValueChange: (projectId: string) => void
  onValueSelected?: () => void
  openSearchRef?: React.Ref<() => void>
  menuTrigger?: {
    label: string
    searchHint: React.ReactNode
    shortcut: (id: string | null) => React.ReactNode
    recentIds?: readonly string[]
    onChat?: () => void
    chatSelected: boolean
  }
  onAddProject?: () => void
  onManageProjects?: () => void
  addProjectMenu?: ProjectComboboxAddProjectMenu
  placeholder?: string
  triggerClassName?: string
  invalid?: boolean
  describedBy?: string
}

const CHAT_KEY = 'chat-without-project'
const ADD_PROJECT_KEY = 'add-project'
const MANAGE_PROJECTS_KEY = 'manage-projects'
const NON_DEFAULT_PROJECT_KEYS: ReadonlySet<string> = new Set([MANAGE_PROJECTS_KEY, CHAT_KEY])
const ROOT_ATTRIBUTE = 'data-project-combobox-root'

function preventInsideControlDismiss(event: {
  target: EventTarget | null
  preventDefault: () => void
}): void {
  if (isWithinComboboxRoot(event.target, ROOT_ATTRIBUTE) || isWithinAddProjectMenu(event.target)) {
    event.preventDefault()
  }
}

/** Use one search input and one shared pointer/keyboard cursor; pin Add project so empty/long lists keep it reachable. */
export default function ProjectCombobox({
  options,
  value,
  onValueChange,
  onValueSelected,
  menuTrigger,
  openSearchRef,
  onAddProject,
  onManageProjects,
  addProjectMenu,
  placeholder = 'Choose project',
  triggerClassName,
  invalid = false,
  describedBy
}: ProjectComboboxProps): React.JSX.Element {
  const t = useTranslate()
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const [cascadeOpen, setCascadeOpen] = useState(false)
  const [cascadeAutoFocus, setCascadeAutoFocus] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)
  const menuTriggerRef = useRef<HTMLButtonElement>(null)
  const searchInMenu = Boolean(menuTrigger)
  const onChat = menuTrigger?.onChat
  const openState = useState(false)
  // The field's own arrow keys arm a row from the closed list, so its order must already match.
  const defaultRecentIds = useRecentProjectIds(!searchInMenu)
  const recentIds = menuTrigger?.recentIds ?? defaultRecentIds
  const hasAddProjectRow = Boolean(onAddProject || addProjectMenu)
  const hasManageProjectsRow = Boolean(onManageProjects)
  const sectionsFor = useCallback(
    (query: string) =>
      projectComboboxSections(
        options,
        query,
        recentIds,
        searchInMenu ? START_PAGE_PROJECT_DIGITS.length : undefined
      ),
    [options, recentIds, searchInMenu]
  )
  // Derive keys from the displayed sections: folder grouping changes raw rank order, so keyboard selection must follow what users see.
  const deriveRowKeys = useCallback(
    (query: string): string[] => [
      ...(onChat && !query ? [CHAT_KEY] : []),
      ...sectionsFor(query).flatMap((section) => section.items.map((match) => match.option.id)),
      ...(hasAddProjectRow ? [ADD_PROJECT_KEY] : []),
      ...(hasManageProjectsRow ? [MANAGE_PROJECTS_KEY] : [])
    ],
    [hasAddProjectRow, hasManageProjectsRow, onChat, sectionsFor]
  )
  const {
    query,
    setQuery,
    open,
    setOpen,
    close: closeCombobox,
    handleOpenChange: handleComboboxOpenChange,
    armedKey,
    arm,
    moveArm,
    inputRef,
    listId,
    setListNode
  } = useTypeAheadCombobox(deriveRowKeys, { openState, nonDefaultKeys: NON_DEFAULT_PROJECT_KEYS })

  useImperativeHandle(
    openSearchRef,
    () => () => {
      setCascadeOpen(false)
      setOpen(true)
      inputRef.current?.focus()
    },
    [inputRef, setOpen]
  )

  const close = useCallback((): void => {
    setCascadeOpen(false)
    closeCombobox()
  }, [closeCombobox])

  const handleOpenChange = useCallback(
    (next: boolean): void => {
      if (!next) {
        setCascadeOpen(false)
      }
      handleComboboxOpenChange(next)
    },
    [handleComboboxOpenChange]
  )

  const sections = useMemo(() => sectionsFor(query), [query, sectionsFor])
  const ambiguous = useMemo(() => getAmbiguousProjectOptionIds(options), [options])
  const selected = options.find((option) => option.id === value) ?? null
  const committed = selected !== null && (searchInMenu || query.length === 0)

  const commit = useCallback(
    (key: string | null): void => {
      if (key === null) {
        return
      }
      close()
      if (key === CHAT_KEY) {
        onChat?.()
        return
      }
      if (key === ADD_PROJECT_KEY) {
        onAddProject?.()
        return
      }
      if (key === MANAGE_PROJECTS_KEY) {
        onManageProjects?.()
        return
      }
      onValueChange(key)
      onValueSelected?.()
    },
    [close, onAddProject, onChat, onManageProjects, onValueChange, onValueSelected]
  )

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>): void => {
      if (event.key === 'Tab' && searchInMenu) {
        // Resume native tab order at the trigger instead of looping in the portaled search.
        event.stopPropagation()
        close()
        menuTriggerRef.current?.focus()
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        setCascadeOpen(false)
        setOpen(true)
        moveArm(event.key === 'ArrowDown' ? 1 : -1)
        return
      }
      if (
        (event.key === 'Enter' || event.key === 'ArrowRight') &&
        open &&
        armedKey === ADD_PROJECT_KEY &&
        addProjectMenu
      ) {
        event.preventDefault()
        setCascadeAutoFocus(true)
        if (cascadeOpen) {
          focusCascadedAddProjectMenuFirstItem()
        } else {
          setCascadeOpen(true)
        }
        return
      }
      if (event.key === 'Enter' && open) {
        event.preventDefault()
        commit(armedKey)
        return
      }
      // Handle Escape even while closed to clear stranded queries; bubble only when there is no committed display to restore.
      if (event.key === 'Escape' && (open || query.length > 0)) {
        event.preventDefault()
        event.stopPropagation()
        if (cascadeOpen) {
          setCascadeOpen(false)
          return
        }
        close()
        menuTriggerRef.current?.focus()
        return
      }
      if (event.key === 'Backspace' && !searchInMenu && committed && selected) {
        event.preventDefault()
        setCascadeOpen(false)
        setQuery(selected.displayName)
        setOpen(true)
      }
    },
    [
      addProjectMenu,
      armedKey,
      cascadeOpen,
      close,
      commit,
      committed,
      moveArm,
      open,
      query,
      searchInMenu,
      selected,
      setOpen,
      setQuery
    ]
  )

  const projectLabel = t('auto.components.new.workspace.ProjectCombobox.label', 'Project')
  const searchLabel = t(
    'auto.components.repo.RepoCombobox.a0c48f5f29',
    'Search projects/folders...'
  )
  const searchInput = (
    <ImeInput
      ref={inputRef}
      type="text"
      role="combobox"
      data-project-combobox-root="true"
      aria-label={searchInMenu ? searchLabel : projectLabel}
      aria-expanded={open}
      aria-controls={listId}
      aria-autocomplete="list"
      aria-activedescendant={open && armedKey ? `${listId}-armed` : undefined}
      aria-invalid={invalid ? true : undefined}
      aria-describedby={describedBy}
      value={query}
      placeholder={searchInMenu ? searchLabel : committed ? '' : placeholder}
      onChange={(event) => {
        setQuery(event.target.value)
        setOpen(true)
      }}
      onFocus={() => setOpen(true)}
      onBlur={(event) => {
        const next = event.relatedTarget
        // A parent dialog's trap can refocus this field as a nested dialog mounts; Radix misses focus that leaves before the list mounts.
        if (
          next instanceof Element &&
          !isWithinComboboxRoot(next, ROOT_ATTRIBUTE) &&
          !contentRef.current?.contains(next) &&
          !isWithinAddProjectMenu(next)
        ) {
          close()
        }
      }}
      onKeyDown={handleKeyDown}
      className={cn(
        'w-full min-w-0 bg-transparent outline-none placeholder:text-muted-foreground',
        searchInMenu ? 'text-[13px]' : 'text-sm',
        committed && !searchInMenu && 'text-transparent caret-foreground'
      )}
    />
  )

  // Chat above and Add project below already say there are no projects.
  const isPlainEmptyMenu = Boolean(onChat) && !query && options.length === 0

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      {menuTrigger ? (
        <PopoverTrigger asChild>
          <Button
            ref={menuTriggerRef}
            data-project-combobox-root="true"
            type="button"
            variant="choice-chip"
            size="xs"
            aria-label={`${menuTrigger.label} · ${t('startPage.projectOrFolder', 'Project or folder')}`}
            aria-describedby={describedBy}
            aria-invalid={invalid || undefined}
            className="h-7"
          >
            {menuTrigger.label}
            {menuTrigger.searchHint}
            <ChevronDown className="size-3.5" />
          </Button>
        </PopoverTrigger>
      ) : (
        <Tooltip open={tooltipOpen && committed && !open} onOpenChange={setTooltipOpen}>
          <PopoverAnchor asChild>
            <TooltipTrigger asChild>
              <div
                data-project-combobox-root="true"
                onClick={() => {
                  inputRef.current?.focus()
                  setOpen(true)
                }}
                className={cn(
                  COMBOBOX_FIELD_SHELL,
                  invalid && 'border-destructive ring-destructive/20 dark:ring-destructive/40',
                  triggerClassName
                )}
              >
                <span className="flex w-4 shrink-0 items-center justify-center">
                  {committed && selected ? <ProjectOptionMark option={selected} /> : null}
                </span>
                <div className="relative min-w-0 flex-1 overflow-hidden">
                  {searchInput}
                  {committed && selected ? (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 flex min-w-0 items-center text-sm"
                    >
                      <span className="truncate">{selected.displayName}</span>
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={t(
                    'auto.components.new.workspace.ProjectCombobox.browse',
                    'Browse projects'
                  )}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.stopPropagation()
                    inputRef.current?.focus()
                    handleOpenChange(!open)
                  }}
                  className="-mr-1 flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <ChevronDown
                    className={cn('size-3.5 transition-transform', open && 'rotate-180')}
                  />
                </button>
              </div>
            </TooltipTrigger>
          </PopoverAnchor>
          {committed && selected ? (
            <TooltipContent side="top" sideOffset={4} className="max-w-96 break-all">
              <div className="font-medium">{selected.displayName}</div>
              <div>{translateProjectOptionDetail(selected.detail)}</div>
            </TooltipContent>
          ) : null}
        </Tooltip>
      )}
      {/* Closing must remove the selector before a nested dialog takes focus. */}
      {open ? (
        <PopoverContent
          ref={contentRef}
          align={menuTrigger ? 'end' : 'start'}
          sideOffset={4}
          collisionPadding={8}
          className={cn(
            'flex w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-16px)] min-w-[17rem] flex-col',
            menuTrigger && 'w-80',
            COMBOBOX_POPOVER_SURFACE
          )}
          // Keep focus in the search input; automatic open/close focus would move it away.
          onOpenAutoFocus={(event) => {
            event.preventDefault()
            if (searchInMenu) {
              inputRef.current?.focus()
            }
          }}
          onCloseAutoFocus={(event) => event.preventDefault()}
          // The search anchor sits outside Radix content; preserve interactions inside this control instead of dismissing them as outside events.
          onFocusOutside={preventInsideControlDismiss}
          onInteractOutside={preventInsideControlDismiss}
        >
          {searchInMenu ? (
            <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-4">
              <Search className="size-3.5 shrink-0 text-muted-foreground" />
              {searchInput}
            </div>
          ) : null}
          {/* Keep scrolling options and pinned Add under the same listbox. */}
          <div
            id={listId}
            role="listbox"
            aria-label={t('auto.components.new.workspace.ProjectCombobox.listLabel', 'Projects')}
            className="flex min-h-0 flex-col"
          >
            {/* Presentation preserves listbox ownership through this scrolling wrapper. */}
            <div
              ref={setListNode}
              role="presentation"
              className="max-h-72 min-h-0 flex-1 overflow-y-auto p-1.5 scrollbar-sleek"
            >
              {menuTrigger?.onChat && !query ? (
                <ChatOption
                  current={menuTrigger.chatSelected}
                  shortcut={menuTrigger.shortcut(null)}
                  armed={armedKey === CHAT_KEY}
                  listId={listId}
                  onArm={() => {
                    setCascadeOpen(false)
                    arm(CHAT_KEY)
                  }}
                  onChoose={() => commit(CHAT_KEY)}
                />
              ) : null}
              {sections.every((section) => section.items.length === 0) && !isPlainEmptyMenu ? (
                // Match row height so empty results stay visually neutral.
                <p className="flex h-8 items-center px-2.5 text-[13px] leading-4 text-muted-foreground">
                  {options.length === 0 && !query
                    ? t(
                        'auto.components.new.workspace.ProjectCombobox.noProjects',
                        'No projects yet.'
                      )
                    : t(
                        'auto.components.new.workspace.ProjectCombobox.empty',
                        'No projects match your search.'
                      )}
                </p>
              ) : null}
              {sections.map((section) => (
                // Group role preserves accessible ownership and makes section headings announceable.
                <div key={section.key} role="group" aria-label={section.heading ?? undefined}>
                  {section.heading ? (
                    <div
                      aria-hidden="true"
                      className="px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-[0.05em] text-muted-foreground uppercase"
                    >
                      {section.heading}
                    </div>
                  ) : null}
                  {section.items.map((scored) => (
                    <ProjectOptionRow
                      key={scored.option.id}
                      option={scored.option}
                      nameHits={scored.nameHits}
                      detailHits={scored.detailHits}
                      armed={armedKey === scored.option.id}
                      current={scored.option.id === value}
                      trailing={
                        menuTrigger && (
                          <>
                            {menuTrigger.shortcut(scored.option.id)}
                            {scored.option.id === value ? (
                              <Check className="size-3.5 shrink-0" />
                            ) : null}
                          </>
                        )
                      }
                      ambiguous={ambiguous.has(scored.option.id)}
                      optionId={armedKey === scored.option.id ? `${listId}-armed` : undefined}
                      onArm={() => {
                        setCascadeOpen(false)
                        arm(scored.option.id)
                      }}
                      onCommit={() => commit(scored.option.id)}
                    />
                  ))}
                </div>
              ))}
            </div>
            <ProjectComboboxAddProjectOption
              optionId={armedKey === ADD_PROJECT_KEY ? `${listId}-armed` : undefined}
              armed={armedKey === ADD_PROJECT_KEY}
              manageOptionId={armedKey === MANAGE_PROJECTS_KEY ? `${listId}-armed` : undefined}
              manageArmed={armedKey === MANAGE_PROJECTS_KEY}
              cascadeOpen={cascadeOpen}
              cascadeAutoFocus={cascadeAutoFocus}
              addProjectMenu={addProjectMenu}
              onAddProject={onAddProject}
              onManageProjects={onManageProjects}
              onArm={() => arm(ADD_PROJECT_KEY)}
              onArmManage={() => {
                setCascadeOpen(false)
                arm(MANAGE_PROJECTS_KEY)
              }}
              onCommitPlain={() => commit(ADD_PROJECT_KEY)}
              onCommitManage={() => commit(MANAGE_PROJECTS_KEY)}
              onCascadeOpenChange={setCascadeOpen}
              onCascadeAutoFocusChange={setCascadeAutoFocus}
              onCloseCombobox={close}
              onFocusSearchInput={() => inputRef.current?.focus()}
            />
          </div>
        </PopoverContent>
      ) : null}
    </Popover>
  )
}
