import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import React, { useCallback, useMemo, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { isWithinAddProjectMenu } from '@/components/sidebar/project-admission/menu/add-project-menu-dom'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { NewWorkspaceProjectOption } from '@/lib/workspace/creation/new-workspace-project-options'
import { useTranslate } from '@/i18n/use-translate'
import {
  getAmbiguousProjectOptionIds,
  rankProjectOptions,
  sectionProjectOptions
} from './project-combobox-matching'
import { focusCascadedAddProjectMenuFirstItem } from './ProjectComboboxAddProjectOption'
import type { ProjectComboboxAddProjectMenu } from './ProjectComboboxAddProjectOption'
import {
  ADD_PROJECT_KEY,
  MANAGE_PROJECTS_KEY,
  NON_DEFAULT_PROJECT_KEYS,
  OPEN_BLANK_WORKSPACE_KEY,
  ProjectComboboxListbox
} from './ProjectComboboxListbox'
import { ProjectOptionMark } from './ProjectComboboxRow'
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
  onValueSelected?: (projectId: string) => void
  onAddProject?: () => void
  onManageProjects?: () => void
  onOpenFolderAsBlankWorkspace?: () => void
  addProjectMenu?: ProjectComboboxAddProjectMenu
  placeholder?: string
  triggerClassName?: string
  invalid?: boolean
  describedBy?: string
}

const ROOT_ATTRIBUTE = 'data-project-combobox-root'

function preventInsideControlDismiss(event: {
  target: EventTarget | null
  preventDefault: () => void
}): void {
  if (isWithinComboboxRoot(event.target, ROOT_ATTRIBUTE) || isWithinAddProjectMenu(event.target)) {
    event.preventDefault()
  }
}

/** Use one search field and one shared pointer/keyboard cursor; pin Add project so empty/long lists keep it reachable. */
export default function ProjectCombobox({
  options,
  value,
  onValueChange,
  onValueSelected,
  onAddProject,
  onManageProjects,
  onOpenFolderAsBlankWorkspace,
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
  const recentIds = useRecentProjectIds()
  const hasAddProjectRow = Boolean(onAddProject || addProjectMenu)
  const hasManageProjectsRow = Boolean(onManageProjects)
  const hasOpenBlankWorkspaceRow = Boolean(onOpenFolderAsBlankWorkspace)
  // Derive keys from the displayed sections: folder grouping changes raw rank order, so keyboard selection must follow what users see.
  const deriveRowKeys = useCallback(
    (query: string): string[] => [
      ...sectionProjectOptions(
        rankProjectOptions(options, query, recentIds),
        query,
        recentIds
      ).flatMap((section) => section.items.map((match) => match.option.id)),
      ...(hasAddProjectRow ? [ADD_PROJECT_KEY] : []),
      ...(hasOpenBlankWorkspaceRow ? [OPEN_BLANK_WORKSPACE_KEY] : []),
      ...(hasManageProjectsRow ? [MANAGE_PROJECTS_KEY] : [])
    ],
    [hasAddProjectRow, hasManageProjectsRow, hasOpenBlankWorkspaceRow, options, recentIds]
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
  } = useTypeAheadCombobox(deriveRowKeys, { nonDefaultKeys: NON_DEFAULT_PROJECT_KEYS })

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

  const matches = useMemo(
    () => rankProjectOptions(options, query, recentIds),
    [options, query, recentIds]
  )
  const sections = useMemo(
    () => sectionProjectOptions(matches, query, recentIds),
    [matches, query, recentIds]
  )
  const ambiguous = useMemo(() => getAmbiguousProjectOptionIds(options), [options])
  const selected = options.find((option) => option.id === value) ?? null
  const committed = selected !== null && query.length === 0

  const commit = useCallback(
    (key: string | null): void => {
      if (key === null) {
        return
      }
      close()
      if (key === ADD_PROJECT_KEY) {
        onAddProject?.()
        return
      }
      if (key === MANAGE_PROJECTS_KEY) {
        onManageProjects?.()
        return
      }
      if (key === OPEN_BLANK_WORKSPACE_KEY) {
        onOpenFolderAsBlankWorkspace?.()
        return
      }
      onValueChange(key)
      onValueSelected?.(key)
    },
    [
      close,
      onAddProject,
      onManageProjects,
      onOpenFolderAsBlankWorkspace,
      onValueChange,
      onValueSelected
    ]
  )

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>): void => {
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
        return
      }
      if (event.key === 'Backspace' && committed && selected) {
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
      selected,
      setOpen,
      setQuery
    ]
  )

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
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
                <ImeInput
                  ref={inputRef}
                  type="text"
                  role="combobox"
                  data-project-combobox-root="true"
                  aria-label={t('auto.components.new.workspace.ProjectCombobox.label', 'Project')}
                  aria-expanded={open}
                  aria-controls={listId}
                  aria-autocomplete="list"
                  aria-activedescendant={open && armedKey ? `${listId}-armed` : undefined}
                  aria-invalid={invalid ? true : undefined}
                  aria-describedby={describedBy}
                  value={query}
                  placeholder={committed ? '' : placeholder}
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
                    'w-full min-w-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground',
                    committed && 'text-transparent caret-foreground'
                  )}
                />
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
                  setOpen(!open)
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
            <div>{selected.detail}</div>
          </TooltipContent>
        ) : null}
      </Tooltip>
      {/* Closing must remove the selector before a nested dialog takes focus. */}
      {open ? (
        <PopoverContent
          ref={contentRef}
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className={cn(
            'flex w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-16px)] min-w-[17rem] flex-col',
            COMBOBOX_POPOVER_SURFACE
          )}
          // Keep focus in the search anchor; automatic open/close focus would move it away.
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          // The search anchor sits outside Radix content; preserve interactions inside this control instead of dismissing them as outside events.
          onFocusOutside={preventInsideControlDismiss}
          onInteractOutside={preventInsideControlDismiss}
        >
          <ProjectComboboxListbox
            listId={listId}
            setListNode={setListNode}
            matches={matches}
            optionsCount={options.length}
            sections={sections}
            ambiguous={ambiguous}
            armedKey={armedKey}
            value={value}
            cascadeOpen={cascadeOpen}
            cascadeAutoFocus={cascadeAutoFocus}
            addProjectMenu={addProjectMenu}
            onAddProject={onAddProject}
            onManageProjects={onManageProjects}
            onOpenFolderAsBlankWorkspace={onOpenFolderAsBlankWorkspace}
            arm={arm}
            commit={commit}
            setCascadeOpen={setCascadeOpen}
            setCascadeAutoFocus={setCascadeAutoFocus}
            close={close}
            onFocusSearchInput={() => inputRef.current?.focus()}
          />
        </PopoverContent>
      ) : null}
    </Popover>
  )
}
