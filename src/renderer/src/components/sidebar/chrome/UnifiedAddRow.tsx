import { useCallback, useState } from 'react'
import { GitBranch, Plus, Server } from 'lucide-react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { BotFaceIcon } from '@/components/icons/BotFaceIcon'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useBotsEnabled } from '@/lib/bot-catalog'
import { appStoreActions } from '@/store/actions'
import {
  AddRemoteHostDialog,
  type AddRemoteHostMode
} from '../host-admission/ssh/AddRemoteHostDialog'
import type { AddRepoDialogEntryRequest } from '../project-admission/dialog/add-repo-dialog-types'
import { AddProjectMenu } from '../project-admission/menu/AddProjectMenu'
import { AddRemoteHostItems } from '../project-admission/menu/AddRemoteHostItems'

const LazyBotCreationDialog = lazyWithPreload(
  () =>
    import('../../bots/create/lazy-bot-dialogs').then((module) => ({
      default: module.LazyBotCreationDialog
    })),
  { reloadKey: 'lazy-bot-dialogs' }
)

const noop = (): void => {}

/** Everything the sidebar can list, added from the end of the list. */
export function UnifiedAddRow({ onOpenBot = noop }: { onOpenBot?: () => void }): React.JSX.Element {
  const t = useTranslate()
  const botsEnabled = useBotsEnabled()
  const [remoteHostMode, setRemoteHostMode] = useState<AddRemoteHostMode | null>(null)
  const [botCreation, setBotCreation] = useState<'new' | 'import' | null>(null)
  const label = t('sidebar.unified.add', 'Add')
  const openEntry = useCallback(
    (entryRequest: AddRepoDialogEntryRequest) =>
      appStoreActions.openModal('add-repo', { entryRequest }),
    []
  )
  return (
    <div className="border-t border-worktree-sidebar-border px-2 py-1">
      <AddProjectMenu
        side="top"
        align="start"
        preserveWorkspaceBoardOpen
        onOpenEntryRequest={openEntry}
        onOpenRemoteHostDialog={setRemoteHostMode}
        extras={{
          title: label,
          before: (
            <>
              <DropdownMenuItem
                onSelect={() =>
                  appStoreActions.openModal('new-workspace-composer', {
                    telemetrySource: 'sidebar',
                    startsWorkspace: true
                  })
                }
              >
                <GitBranch />
                {t('sidebar.unified.newWorkspace', 'New workspace…')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          ),
          after: (
            <>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <Server />
                  {t('sidebar.unified.remoteComputer', 'Remote computer')}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-64" data-workspace-board-preserve-open="">
                  <AddRemoteHostItems onSelect={setRemoteHostMode} />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              {botsEnabled ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setBotCreation('new')}>
                    <BotFaceIcon />
                    {t('sidebar.unified.newBot', 'New bot…')}
                  </DropdownMenuItem>
                </>
              ) : null}
            </>
          )
        }}
      >
        <button
          type="button"
          className="flex h-7 w-full items-center gap-1.5 rounded-md px-1.5 text-left text-[13px] leading-4 text-muted-foreground transition-colors hover:bg-worktree-sidebar-accent hover:text-worktree-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
        >
          <span className="flex size-4 shrink-0 items-center justify-center">
            <Plus aria-hidden className="size-3.5" />
          </span>
          {label}
        </button>
      </AddProjectMenu>
      <AddRemoteHostDialog mode={remoteHostMode} onOpenChange={setRemoteHostMode} />
      {botCreation ? (
        <LazyBotCreationDialog.WithFallback
          fallback={null}
          mode={botCreation}
          onClose={() => setBotCreation(null)}
          onOpened={onOpenBot}
          onImport={() => setBotCreation('import')}
        />
      ) : null}
    </div>
  )
}
