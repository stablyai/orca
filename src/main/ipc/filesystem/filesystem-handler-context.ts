import type { ChildProcess } from 'node:child_process'
import type { FileHandle } from 'node:fs/promises'
import type { Store } from '../../persistence/loading-store/store'
import type { CommitMessageAgentEnvironmentResolvers } from '../../text-generation/execution/commit-message-agent-environment'
import type { DownloadDestinationVersion } from './downloads/filesystem-download-promotion'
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
    cleanupTemp: boolean
  ) => Promise<DownloadSession | null>
}

export type FilesystemHandlerContext = DownloadSessionContext & {
  store: Store
  /** Before a local file save: what records it once it lands (a bot's MEMORY.md); null for others. */
  beforeEditorSave?: (path: string) => Promise<((saved: string) => void) | null>
  /** Moves an authorized local path to the OS trash; Electron main uses `shell.trashItem`, backend uses `runtime-ipc.host`. */
  trashItem?: (path: string) => Promise<void>
  commitMessageAgentEnv?: CommitMessageAgentEnvironmentResolvers
  activeTextSearches: Map<string, ChildProcess>
  listFilesCancellations: SenderScopedRequestCancellations
  gitStatusCancellations: SenderScopedRequestCancellations
}

export function createDownloadSessionContext(): DownloadSessionContext {
  const downloadSessions = new Map<string, DownloadSession>()

  const closeDownloadSession = async (
    transferId: string,
    cleanupTemp: boolean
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
          await import('./downloads/filesystem-download-promotion')
        await cleanupLocalTransferPath(session.tempPath)
        throw error
      }
    }
    if (cleanupTemp) {
      const { cleanupLocalTransferPath } = await import('./downloads/filesystem-download-promotion')
      await cleanupLocalTransferPath(session.tempPath)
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
): FilesystemHandlerContext {
  const activeTextSearches = new Map<string, ChildProcess>()
  return {
    store,
    commitMessageAgentEnv,
    activeTextSearches,
    ...createDownloadSessionContext(),
    listFilesCancellations,
    gitStatusCancellations
  }
}
