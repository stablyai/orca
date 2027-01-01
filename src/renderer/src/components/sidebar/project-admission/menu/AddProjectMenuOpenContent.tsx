import React, { useCallback, useEffect, useRef, useState } from 'react'
import { FolderOpen, Globe, Monitor, Plus, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut
} from '@/components/ui/dropdown-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { syncSshConfigTargetsPassively } from '@/runtime/hosts/ssh/ssh-config-passive-sync'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { errorMessage } from '#shared/errors/error-message'
import type { AddRemoteHostMode } from '../../host-admission/ssh/AddRemoteHostDialog'
import type {
  AddProjectMenuAction,
  AddRepoDialogEntryRequest
} from '../dialog/add-repo-dialog-types'
import { useAddRepoHostSelection } from '../host-selection/use-add-repo-host-selection'
import { useReachesServerSshHosts } from '../host-selection/use-reaches-server-ssh-hosts'
import { AddProjectHostSubmenu } from './AddProjectHostSubmenu'
import { launchAddProjectMenuAction } from './launch-add-project-menu-action'

const NOOP_SET_STEP = (): void => {}

const ACTION_ITEMS: readonly {
  action: AddProjectMenuAction
  Icon: LucideIcon
  label: (t: Translate) => string
  showShortcut?: boolean
}[] = [
  {
    action: 'browse',
    Icon: FolderOpen,
    label: (t) => t('auto.components.sidebar.AddProjectMenu.browseFolder', 'Browse folder…'),
    showShortcut: true
  },
  {
    action: 'clone',
    Icon: Globe,
    label: (t) => t('auto.components.sidebar.AddProjectMenu.cloneFromUrl', 'Clone from URL…')
  },
  {
    action: 'create',
    Icon: Plus,
    label: (t) =>
      t('auto.components.sidebar.AddProjectMenu.createNewProject', 'Create new project…')
  },
  {
    action: 'server-ssh',
    Icon: Monitor,
    label: (t) => t('ssh.serverProject.menu', 'Add or open SSH host…')
  }
]

export function AddProjectMenuOpenContent({
  defaultHostId,
  onOpenEntryRequest,
  onBeforeLaunchAction,
  onOpenRemoteHostDialog,
  onNavigateBack,
  onCloseAutoFocus,
  onCloseMenu,
  autoFocusFirstItem,
  side,
  align,
  sideOffset,
  preserveWorkspaceBoardOpen,
  rowVariant = 'default'
}: {
  defaultHostId: ExecutionHostId | null
  onOpenEntryRequest: (request: AddRepoDialogEntryRequest) => void
  onBeforeLaunchAction?: () => void
  onOpenRemoteHostDialog: (mode: AddRemoteHostMode) => void
  onNavigateBack?: () => void
  onCloseAutoFocus?: (event: Event) => void
  onCloseMenu: () => void
  autoFocusFirstItem: boolean
  side: 'top' | 'right' | 'bottom' | 'left'
  align: 'start' | 'center' | 'end'
  sideOffset: number
  preserveWorkspaceBoardOpen: boolean
  rowVariant?: 'default' | 'combobox'
}): React.JSX.Element {
  const t = useTranslate()
  const [hostSubOpen, setHostSubOpen] = useState(false)
  const browseItemRef = useRef<HTMLDivElement>(null)
  // Radix refocuses the trigger in a timeout after closing, which would take focus from the dialog's first field.
  const yieldCloseFocusRef = useRef(false)
  const hostSelection = useAddRepoHostSelection({
    isOpen: true,
    setStep: NOOP_SET_STEP,
    defaultHostId
  })

  // Why: sync ~/.ssh/config when the menu opens so the host submenu stays fresh.
  useEffect(() => {
    void syncSshConfigTargetsPassively()
  }, [])

  const handleSelectAction = useCallback(
    (action: AddProjectMenuAction) => {
      const targetHostId = hostSelection.selectedHostId
      if (!targetHostId) {
        return
      }
      onCloseMenu()
      onBeforeLaunchAction?.()
      // Why: the menu is already closed, so a native picker failure needs a visible error.
      launchAddProjectMenuAction({
        action,
        hostId: targetHostId,
        onOpenEntryRequest: (request) => {
          // Native folder pickers get here only after the menu gave focus back.
          yieldCloseFocusRef.current = true
          onOpenEntryRequest(request)
        }
      }).catch((err: unknown) => toast.error(errorMessage(err)))
    },
    [hostSelection.selectedHostId, onBeforeLaunchAction, onCloseMenu, onOpenEntryRequest]
  )

  const reachesServerSshHosts = useReachesServerSshHosts(
    hostSelection.selectedParsedHost?.kind === 'runtime'
      ? hostSelection.selectedParsedHost.environmentId
      : null
  )
  const actionItems = ACTION_ITEMS.filter(
    ({ action }) => action !== 'server-ssh' || reachesServerSshHosts
  )
  const actionsDisabled = !hostSelection.selectedHostId
  const isComboboxRows = rowVariant === 'combobox'
  const closeHostSubmenu = (): void => {
    if (hostSubOpen) {
      setHostSubOpen(false)
    }
  }

  return (
    <DropdownMenuContent
      side={side}
      align={align}
      sideOffset={sideOffset}
      collisionPadding={8}
      className="w-60 max-w-[calc(100vw-16px)]"
      data-add-project-menu=""
      data-workspace-board-preserve-open={preserveWorkspaceBoardOpen ? '' : undefined}
      onCloseAutoFocus={(event) => {
        onCloseAutoFocus?.(event)
        if (yieldCloseFocusRef.current) {
          event.preventDefault()
        }
      }}
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        if (autoFocusFirstItem) {
          browseItemRef.current?.focus()
        }
      }}
      onKeyDown={(event) => {
        if (!onNavigateBack || hostSubOpen) {
          return
        }
        if (event.key === 'ArrowLeft' || event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onCloseMenu()
          onNavigateBack()
        }
      }}
    >
      <div
        className={cn(
          'flex items-center justify-between gap-2',
          isComboboxRows ? 'h-8 px-2.5' : 'min-h-[26px] py-0.5 pr-1 pl-2.5'
        )}
      >
        <span className="shrink-0 text-2xs font-semibold text-muted-foreground select-none">
          {t('auto.components.sidebar.SidebarHeader.addProject', 'Add project')}
        </span>
        <AddProjectHostSubmenu
          hostSelection={hostSelection}
          subOpen={hostSubOpen}
          onSubOpenChange={setHostSubOpen}
          onOpenRemoteHostDialog={(mode) => {
            yieldCloseFocusRef.current = true
            onBeforeLaunchAction?.()
            onOpenRemoteHostDialog(mode)
          }}
          onHostPicked={() => {
            requestAnimationFrame(() => browseItemRef.current?.focus())
          }}
          preserveWorkspaceBoardOpen={preserveWorkspaceBoardOpen}
        />
      </div>
      {actionItems.map(({ action, Icon, label, showShortcut }) => (
        <DropdownMenuItem
          key={action}
          ref={action === 'browse' ? browseItemRef : undefined}
          variant={isComboboxRows ? 'combobox' : 'default'}
          disabled={actionsDisabled}
          onPointerMove={closeHostSubmenu}
          onSelect={() => handleSelectAction(action)}
        >
          {isComboboxRows ? (
            <span className="flex size-4 shrink-0 items-center justify-center">
              <Icon className="size-3.5 text-muted-foreground" />
            </span>
          ) : (
            <Icon />
          )}
          <span className="truncate">{label(t)}</span>
          {showShortcut ? <DropdownMenuShortcut>↵</DropdownMenuShortcut> : null}
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  )
}
