import { useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store'
import { ERROR_TOAST_DURATION } from '@/store/repos/repo-state'
import type { Project } from '#shared/project/project-types'
import { moveProjectToContainer, projectHasOpenTerminals } from './move-project-to-container'

/** `move` asks first and shows the result. It returns the id of the repo in the container, or null. */
export function useMoveProjectToContainer(): {
  moving: boolean
  move: (project: Pick<Project, 'id' | 'displayName' | 'kind'>) => Promise<string | null>
} {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [moving, setMoving] = useState(false)

  const move = async (
    project: Pick<Project, 'id' | 'displayName' | 'kind'>
  ): Promise<string | null> => {
    const name = project.displayName
    if (projectHasOpenTerminals(useAppStore.getState(), project.id)) {
      toast.error(t('containerHost.failed', 'Could not run the project in a container'), {
        description: t(
          'containerHost.closeTerminals',
          'Close the terminals of this project first.'
        ),
        duration: ERROR_TOAST_DURATION
      })
      return null
    }
    const description = t(
      'containerHost.confirmDescription',
      'Your files stay where they are. Claude, terminals and git run in the container. Open tabs, chat history, workspace details, project settings and agent sign-ins start new there. Agents can change all files of this project and use the internet.'
    )
    const oldWorkspaces = t(
      'containerHost.confirmOldWorkspaces',
      'Orca does not show the old workspaces there, but their files and branches stay.'
    )
    const confirmed = await confirm({
      title: t('containerHost.confirmTitle', 'Run {{name}} in a container?', { name }),
      description: project.kind === 'folder' ? `${description} ${oldWorkspaces}` : description,
      confirmLabel: t('containerHost.move', 'Run in container')
    })
    if (!confirmed) {
      return null
    }
    setMoving(true)
    const repoId = await moveProjectToContainer(project.id).catch((error: unknown) => {
      toast.error(t('containerHost.failed', 'Could not run the project in a container'), {
        description: readIpcErrorDetail(error) ?? String(error),
        duration: ERROR_TOAST_DURATION
      })
      return null
    })
    setMoving(false)
    if (repoId) {
      toast.success(t('containerHost.moved', '{{name}} runs in a container now.', { name }))
    }
    return repoId
  }
  return { moving, move }
}
