import { useRef, useState } from 'react'
import { FolderInput, FolderPlus, Folder, Search } from 'lucide-react'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { Input } from '@/components/ui/input'
import {
  filterWorkspaceComboboxOptions,
  sharedWorkspaceNames,
  shownWorkspaceBranch
} from '@/components/automations/authoring/automation-picker-search'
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
  const t = useTranslate()
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger className="[&>svg:last-child]:size-3.5">
        <FolderInput className="size-3.5 shrink-0" />
        {t('tabMove.menuItem', 'Move to Workspace')}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent
        animation="none"
        className="max-h-(--radix-context-menu-content-available-height) max-w-[min(22rem,calc(100vw-1rem))] min-w-56 flex flex-col"
      >
        <WorkspaceItems {...props} />
      </ContextMenuSubContent>
    </ContextMenuSub>
  )
}

function WorkspaceItems({ worktreeId, tabId }: Props): React.JSX.Element | null {
  const t = useTranslate()
  const firstTarget = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [{ from, targets, sharedNames }] = useState(() => {
    const targets = listTabMoveTargets(worktreeId, tabId)
    return {
      from: workspaceTabCanLeave(worktreeId, tabId),
      targets,
      sharedNames: sharedWorkspaceNames(targets)
    }
  })
  if (!from) {
    return null
  }
  const project = tabMoveProject(from)
  const showProjects = targets.some((target) => target.repoId !== project?.id)
  const filtered = filterWorkspaceComboboxOptions(targets, query, sharedNames)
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
      {targets.length > 8 && (
        <div className="flex w-80 max-w-full items-center gap-2 px-2 py-1 text-muted-foreground">
          <Search className="size-3.5 shrink-0" />
          <Input
            surface="embedded"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t(
              'auto.components.automations.WorkspaceCombobox.8e9c8cc6b5',
              'Search workspaces...'
            )}
            onKeyDown={(e) => {
              if (e.key === 'Escape' || e.key === 'Tab') {
                return
              }
              e.stopPropagation()
              if (isImeOwnedKeyboardEvent(e)) {
                return
              }
              if (e.key === 'Enter') {
                e.preventDefault()
                firstTarget.current?.click()
              } else if (e.key === 'ArrowDown') {
                e.preventDefault()
                firstTarget.current?.focus()
              }
            }}
          />
        </div>
      )}
      {targets.length > 0 && (
        <div className="min-h-0 max-h-72 overflow-y-auto scrollbar-sleek">
          {filtered.map((target, index) => {
            const branch = shownWorkspaceBranch(target, sharedNames)
            return (
              <ContextMenuItem
                key={target.id}
                ref={index === 0 ? firstTarget : undefined}
                textValue={target.displayName}
                title={`${target.displayName} · ${target.path}`}
                onSelect={() => move(target.id)}
              >
                <Folder className="size-3.5 shrink-0" />
                <span className="truncate">
                  {target.displayName}
                  {branch && <span className="text-muted-foreground"> · {branch}</span>}
                </span>
                {showProjects && target.project && (
                  <span className="ml-auto max-w-[45%] shrink-0 truncate pl-3 text-xs text-muted-foreground">
                    {target.project}
                  </span>
                )}
              </ContextMenuItem>
            )
          })}
          {!filtered.length && (
            <ContextMenuItem disabled>
              {t(
                'auto.components.automations.WorkspaceCombobox.ee5b280eba',
                'No workspaces found.'
              )}
            </ContextMenuItem>
          )}
        </div>
      )}
    </>
  )
}
