import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '../../ui/button'
import { dirname } from '@/lib/path'
import { useTranslate } from '@/i18n/use-translate'
import { extractIpcErrorMessage } from '../../../runtime/errors/ipc-error'
import { getFolderWorkspacePathStatusTitle } from '@/lib/workspace/paths/folder-workspace-path-status'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  isConfirmedStaleFolderPathStatus,
  type FolderWorkspacePathStatus
} from '../../../../../shared/folder-workspaces/folder-workspace-path-status'

export function RepositoryLocateFolderAction({
  path,
  setupId
}: {
  path: string
  setupId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const [staleStatus, setStaleStatus] = useState<FolderWorkspacePathStatus | null>(null)
  const [locating, setLocating] = useState(false)

  useEffect(() => {
    let current = true
    setStaleStatus(null)
    window.api.folderWorkspaces
      .getPathStatus({ scope: 'path', path })
      .then((status) => {
        if (current) {
          setStaleStatus(isConfirmedStaleFolderPathStatus(status) ? status : null)
        }
      })
      .catch(() => {})
    return () => {
      current = false
    }
  }, [path])

  if (!staleStatus) {
    return null
  }

  const locate = async (): Promise<void> => {
    const picked = await window.api.shell.pickDirectory({ defaultPath: dirname(path) })
    if (picked) {
      await window.api.projects.updateHostSetup({
        setupId,
        hostId: LOCAL_EXECUTION_HOST_ID,
        updates: { path: picked }
      })
      setStaleStatus(null)
    }
  }

  const onLocate = (): void => {
    setLocating(true)
    locate()
      .catch((error: unknown) => {
        toast.error(extractIpcErrorMessage(error, String(error)))
      })
      .finally(() => setLocating(false))
  }

  return (
    <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
      <span>{getFolderWorkspacePathStatusTitle(staleStatus, t)}</span>
      <Button type="button" variant="outline" size="sm" disabled={locating} onClick={onLocate}>
        {t('settings.repository.locateFolder', 'Locate folder…')}
      </Button>
    </span>
  )
}
