import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { ProjectOptionSection, ScoredProjectOption } from './project-combobox-matching'
import {
  ProjectComboboxAddProjectOption,
  type ProjectComboboxAddProjectMenu
} from './ProjectComboboxAddProjectOption'
import { ProjectOptionRow } from './ProjectComboboxRow'

export const ADD_PROJECT_KEY = 'add-project'
export const MANAGE_PROJECTS_KEY = 'manage-projects'
export const OPEN_BLANK_WORKSPACE_KEY = 'open-folder-as-blank-workspace'
export const NON_DEFAULT_PROJECT_KEYS: ReadonlySet<string> = new Set([
  MANAGE_PROJECTS_KEY,
  OPEN_BLANK_WORKSPACE_KEY
])

type ProjectComboboxListboxProps = {
  listId: string
  setListNode: (node: HTMLDivElement | null) => void
  matches: readonly ScoredProjectOption[]
  optionsCount: number
  sections: readonly ProjectOptionSection[]
  ambiguous: ReadonlySet<string>
  armedKey: string | null
  value: string | null
  cascadeOpen: boolean
  cascadeAutoFocus: boolean
  addProjectMenu?: ProjectComboboxAddProjectMenu
  onAddProject?: () => void
  onManageProjects?: () => void
  onOpenFolderAsBlankWorkspace?: () => void
  arm: (key: string) => void
  commit: (key: string) => void
  setCascadeOpen: (open: boolean) => void
  setCascadeAutoFocus: (autoFocus: boolean) => void
  close: () => void
  onFocusSearchInput: () => void
}

/** Keep scrolling options and pinned Add under the same listbox. */
export function ProjectComboboxListbox({
  listId,
  setListNode,
  matches,
  optionsCount,
  sections,
  ambiguous,
  armedKey,
  value,
  cascadeOpen,
  cascadeAutoFocus,
  addProjectMenu,
  onAddProject,
  onManageProjects,
  onOpenFolderAsBlankWorkspace,
  arm,
  commit,
  setCascadeOpen,
  setCascadeAutoFocus,
  close,
  onFocusSearchInput
}: ProjectComboboxListboxProps): React.JSX.Element {
  const t = useTranslate()
  return (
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
        {matches.length === 0 ? (
          // Match row height so empty results stay visually neutral.
          <p className="flex h-8 items-center justify-center px-2.5 text-[13px] leading-4 text-muted-foreground">
            {optionsCount === 0
              ? t('auto.components.new.workspace.ProjectCombobox.noProjects', 'No projects yet.')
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
        openBlankWorkspaceOptionId={
          armedKey === OPEN_BLANK_WORKSPACE_KEY ? `${listId}-armed` : undefined
        }
        openBlankWorkspaceArmed={armedKey === OPEN_BLANK_WORKSPACE_KEY}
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
        onArmOpenBlankWorkspace={() => {
          setCascadeOpen(false)
          arm(OPEN_BLANK_WORKSPACE_KEY)
        }}
        onCommitOpenBlankWorkspace={
          onOpenFolderAsBlankWorkspace ? () => commit(OPEN_BLANK_WORKSPACE_KEY) : undefined
        }
        onCascadeOpenChange={setCascadeOpen}
        onCascadeAutoFocusChange={setCascadeAutoFocus}
        onCloseCombobox={close}
        onFocusSearchInput={onFocusSearchInput}
      />
    </div>
  )
}
