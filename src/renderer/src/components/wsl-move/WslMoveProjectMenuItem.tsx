import React from 'react'
import { FolderInput } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import type { Repo } from '#shared/repository/repo-types'
import type { WslMoveRowRef } from '#shared/wsl-move/wsl-move-driver-types'
import {
  OfflineWslFolderWorkspace,
  OfflineWslRepo,
  type WslBridgeOfflineProject
} from './distro-offline/OfflineWslProject'
import { useLocalFolderWorkspace } from './distro-offline/use-local-folder-workspace'
import { useWslBridgeOfflineStep } from './distro-offline/use-wsl-bridge-offline-step'
import { useWslBridgeDistroRegistryWatch } from './wsl-bridge-distro-registry'
import { useWslBridgeOfflineActions } from './distro-offline/wsl-bridge-offline-actions'
import { useWslMoveRefusesRepo } from './start-move/use-wsl-move-refuses-repo'
import { wslMoveSeeWhyNotLabel } from './move-dialog/wsl-move-scope-refusal-copy'
import {
  openWslMoveDialogFor,
  useWslMoveTargetForPath,
  useWslMoveTargetForRepo
} from './start-move/wsl-move-entry'

function MoveItem({
  target,
  project,
  refused
}: {
  target: ReturnType<typeof useWslMoveTargetForRepo>
  project: WslMoveRowRef
  /** The move would refuse it as it is, so its dialog is opened for the reason. */
  refused?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!target) {
    return null
  }
  return (
    <DropdownMenuItem onSelect={() => openWslMoveDialogFor(target.distro, project)}>
      <FolderInput className="size-3.5" />
      {refused
        ? wslMoveSeeWhyNotLabel(t)
        : t('wslMove.entry.projectMenu', 'Move to {{distro}} host…', { distro: target.distro })}
    </DropdownMenuItem>
  )
}

/** An offline project's next step, also where its distro has no host yet: Move adds it first. */
function OfflineStepItem({
  project
}: {
  project: WslBridgeOfflineProject
}): React.JSX.Element | null {
  useWslBridgeDistroRegistryWatch()
  const { step } = useWslBridgeOfflineStep(project)
  const action = useWslBridgeOfflineActions(step, project).at(0)
  // The menus around this item already move the project out of its window.
  return action && action.id !== 'mainWindow' ? (
    <DropdownMenuItem disabled={action.disabled} onSelect={() => void action.run()}>
      <FolderInput className="size-3.5" />
      {action.label}
    </DropdownMenuItem>
  ) : null
}

/** "Move to <distro> host…" for a local WSL project; nothing where no move is offered. */
export function WslMoveProjectMenuItem({ repo }: { repo: Repo }): React.JSX.Element | null {
  const target = useWslMoveTargetForRepo(repo)
  const refused = useWslMoveRefusesRepo(target ? repo : null, target?.distro ?? '')
  return (
    <OfflineWslRepo
      repo={repo}
      fallback={
        <MoveItem target={target} project={{ kind: 'repo', id: repo.id }} refused={refused} />
      }
    >
      {(project) => <OfflineStepItem project={project} />}
    </OfflineWslRepo>
  )
}

/** The same for a local folder workspace, from its row's menu. */
export function WslMoveFolderWorkspaceMenuItem({
  folderWorkspaceId
}: {
  folderWorkspaceId: string
}): React.JSX.Element | null {
  const folder = useLocalFolderWorkspace(folderWorkspaceId)
  const target = useWslMoveTargetForPath(folder?.folderPath, !!folder)
  return folder ? (
    <OfflineWslFolderWorkspace
      folder={folder}
      fallback={<MoveItem target={target} project={{ kind: 'folder', id: folder.id }} />}
    >
      {(project) => <OfflineStepItem project={project} />}
    </OfflineWslFolderWorkspace>
  ) : null
}
