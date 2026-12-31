import { toast } from 'sonner'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import type { ComposerHostPairing } from '@/lib/workspace/creation/composer-host-pairing'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { errorMessage } from '#shared/errors/error-message'
import {
  type ExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { getRuntimePathBasename } from '#shared/file-access/cross-platform-path'
import { startThread } from '../threads/start-thread'

const LOADING_NOTICE_DELAY_MS = 250

/** Workspaces without a project open in the main window, and a browser has no computer of its own. */
export function canOpenStandaloneTerminal(): boolean {
  return isMainWindow() && !isWebClientLocation()
}

/** Opens a terminal without a project, in the host's home folder unless one was chosen. */
export async function openStandaloneTerminal(
  hostId: ExecutionHostId,
  folderPath = '~',
  pairing?: ComposerHostPairing
): Promise<void> {
  const name =
    folderPath === '~'
      ? translate('standaloneTerminal.name', 'Terminal')
      : getRuntimePathBasename(folderPath) || folderPath
  let notice: string | number | undefined
  const noticeTimer = window.setTimeout(() => {
    notice = toast.loading(translate('standaloneTerminal.opening', 'Opening terminal…'))
  }, LOADING_NOTICE_DELAY_MS)
  try {
    await startThread(null, () => false, {
      agent: null,
      projectlessHostId: hostId,
      projectlessPairing: pairing,
      projectlessFolder: { folderPath, name }
    })
  } catch (error) {
    toast.error(translate('standaloneTerminal.error', 'Could not open the terminal'), {
      description: errorMessage(error)
    })
  } finally {
    window.clearTimeout(noticeTimer)
    if (notice !== undefined) {
      toast.dismiss(notice)
    }
  }
}

export async function openTerminalInPickedLocalFolder({
  onPicked,
  onCancel
}: {
  onPicked?: () => void
  onCancel?: () => void
}): Promise<void> {
  const folderPath = await window.api.repos.pickDirectory()
  if (folderPath) {
    onPicked?.()
    await openStandaloneTerminal(LOCAL_EXECUTION_HOST_ID, folderPath)
  } else {
    onCancel?.()
  }
}
