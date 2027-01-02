import { useRef, useState } from 'react'
import { FolderInput, FolderPlus } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { WorkspaceComboboxList } from '@/components/automations/authoring/WorkspaceCombobox'
import { sharedWorkspaceNames } from '@/components/automations/authoring/automation-picker-search'
import { useTranslate } from '@/i18n/use-translate'
import {
  currentWindowKey,
  ownerWindowKeyOfWorkspace
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  moveTabToWorkspace,
  workspaceTabCanLeave
} from '@/lib/workspace/tab-moves/move-tab-to-workspace'
import { listTabMoveTargets, tabMoveProject } from '@/lib/workspace/tab-moves/tab-move-targets'
import { moveTabToNewWorkspace } from '@/lib/workspace/tab-moves/create-tab-workspace'

type Props = { worktreeId: string; tabId: string }

export function TabWorkspaceSubmenu(props: Props): React.JSX.Element {
  const search = useRef<HTMLInputElement>(null)
  const t = useTranslate()
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger className="[&>svg:last-child]:size-3.5">
        <FolderInput className="size-3.5 shrink-0" />
        {t('tabMove.menuItem', 'Move to Workspace')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent
        animation="none"
        onKeyDown={(event) => {
          if (search.current && (event.key === 'ArrowDown' || event.key === 'Tab')) {
            event.preventDefault()
            event.stopPropagation()
            search.current.focus()
          }
        }}
        className="max-h-(--radix-context-menu-content-available-height) max-w-[min(22rem,calc(100vw-1rem))] min-w-56 flex flex-col"
      >
        <WorkspaceItems
          {...props}
          setInputNode={(node) => {
            search.current = node
          }}
        />
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}

function WorkspaceItems({
  worktreeId,
  tabId,
  setInputNode
}: Props & { setInputNode: (node: HTMLInputElement | null) => void }): React.JSX.Element | null {
  const t = useTranslate()
  const create = useRef<HTMLDivElement>(null)
  const dismiss = useRef<HTMLDivElement>(null)
  const [{ from, targets, sharedNames, project }] = useState(() => {
    const from = workspaceTabCanLeave(worktreeId, tabId)
    const project = from && tabMoveProject(from, tabId)
    const targets = listTabMoveTargets(worktreeId, tabId)
    return {
      from,
      project,
      targets,
      sharedNames: sharedWorkspaceNames(targets)
    }
  })
  if (!from) {
    return null
  }
  const showProjects = targets.some((row) => row.repoId !== project?.id)
  const move = (workspaceKey: string): void => {
    const { hostId } = from
    const elsewhere = ownerWindowKeyOfWorkspace(workspaceKey, hostId) !== currentWindowKey()
    void moveTabToWorkspace(worktreeId, tabId, { hostId, workspaceKey }, elsewhere, true)
  }
  return (
    <>
      {project && (
        <>
          <ContextMenuItem
            ref={create}
            onSelect={() => {
              void moveTabToNewWorkspace(worktreeId, tabId, from, project.id)
            }}
          >
            <FolderPlus className="size-3.5 shrink-0" />
            <span className="whitespace-nowrap">
              {t('startPage.newWorkspace', 'New workspace')}
            </span>
            <span className="ml-auto truncate pl-3 text-xs text-muted-foreground">
              {project.displayName}
            </span>
          </ContextMenuItem>
          {targets.length > 0 && <ContextMenuSeparator />}
        </>
      )}
      {targets.length > 0 ? (
        <div
          className={cn('flex min-h-0 max-w-full flex-col', showProjects ? 'w-72' : 'w-60')}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              return
            }
            event.stopPropagation()
            if (event.key === 'Tab' && !isImeOwnedKeyboardEvent(event)) {
              event.preventDefault()
              create.current?.focus()
            }
          }}
        >
          <WorkspaceComboboxList
            preserveOrder
            showProjects={showProjects}
            worktrees={targets}
            sharedNames={sharedNames}
            setInputNode={setInputNode}
            onSelect={(id) => {
              dismiss.current?.click()
              move(id)
            }}
          />
          {/* Command options live outside Radix's item collection. Close the full menu on selection. */}
          <ContextMenuItem className="hidden" ref={dismiss} />
        </div>
      ) : null}
    </>
  )
}
