import { rm, type FileHandle } from 'node:fs/promises'
import type { Store } from '../../persistence/loading-store/store'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'
import type { DownloadDestinationVersion } from '../../filesystem/downloads/filesystem-download-promotion'
import type { IpcHandleListener } from '../lazy-ipc-group'
import type { SenderScopedRequestCancellations } from '../renderer-requests/sender-scoped-request-cancellation'

export type DownloadSession = {
  destinationPath: string
  tempPath: string
  destinationVersion: DownloadDestinationVersion | null
  handle: FileHandle
  cleanupTimer: ReturnType<typeof setTimeout>
  disposeRendererLifetime: () => void
}

export type DownloadSessionContext = {
  downloadSessions: Map<string, DownloadSession>
  closeDownloadSession: (
    transferId: string,
    cleanupTemp: boolean,
    reportFailedCleanup?: boolean
  ) => Promise<DownloadSession | null>
}

export type FilesystemHandlerContext = DownloadSessionContext & {
  store: Store
  /** Before a local file save: what records it once it lands (a bot's MEMORY.md); null for others. */
  beforeEditorSave?: (path: string) => Promise<((saved: string) => void) | null>
  /** Moves an authorized local path to the OS trash; Electron main uses `shell.trashItem`, backend uses `runtime-ipc.host`. */
  trashItem?: (path: string) => Promise<void>
  /** Whether an invoke came from a window's own document; Electron main and the backend tell it apart differently. */
  isHostWindowDocument: (event: Parameters<IpcHandleListener>[0]) => boolean
  commitMessageAgentEnv?: CommitMessageAgentEnvironmentResolvers
  listFilesCancellations: SenderScopedRequestCancellations
  gitStatusCancellations: SenderScopedRequestCancellations
}

export function createDownloadSessionContext(): DownloadSessionContext {
  const downloadSessions = new Map<string, DownloadSession>()

  const closeDownloadSession = async (
    transferId: string,
    cleanupTemp: boolean,
    reportFailedCleanup = false
  ): Promise<DownloadSession | null> => {
    const session = downloadSessions.get(transferId)
    if (!session) {
      return null
    }
    downloadSessions.delete(transferId)
    session.disposeRendererLifetime()
    clearTimeout(session.cleanupTimer)
    try {
      await session.handle.close()
    } catch (error) {
      // Why: close can report a lost write (e.g. EIO on network mounts); never promote that file.
      if (!cleanupTemp) {
        const { cleanupLocalTransferPath } =
          await import('../../filesystem/downloads/filesystem-download-promotion')
        await cleanupLocalTransferPath(session.tempPath)
        throw error
      }
    }
    if (cleanupTemp) {
      await rm(session.tempPath, { force: true }).catch((error: unknown) => {
        if (reportFailedCleanup) {
          throw error
        }
      })
    }
    return session
  }

  return { downloadSessions, closeDownloadSession }
}

export function createFilesystemHandlerContext(
  store: Store,
  commitMessageAgentEnv: CommitMessageAgentEnvironmentResolvers | undefined,
  listFilesCancellations: SenderScopedRequestCancellations,
  gitStatusCancellations: SenderScopedRequestCancellations
): Omit<FilesystemHandlerContext, 'isHostWindowDocument'> {
  return {
    store,
    commitMessageAgentEnv,
    ...createDownloadSessionContext(),
    listFilesCancellations,
    gitStatusCancellations
  }
}
