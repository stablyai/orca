import { removeHostTree } from '../filesystem/host-tree-removal'
import { copyPlatformOf } from '../../shared/perforce/workspace-copy/workspace-copy-platform'
import { readProcessesHoldingFolder } from '../windows/windows-folder-holders'
import {
  createLocalWorkspaceCopyBackend,
  type WorkspaceCopyBackend
} from '../../shared/perforce/workspace-copy/workspace-copy-backend'
import { createWorkspaceCopyHost } from '../../shared/perforce/workspace-copy/workspace-copy-host'
import { endWorkspaceCopyHolder } from './perforce-copy-holder-termination'
import { listCopyHostProcesses } from './perforce-copy-host-processes'
import { readPosixFolderHolders } from './perforce-copy-posix-folder-holders'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'

let localBackend: WorkspaceCopyBackend | null = null

function createLocalBackend(): WorkspaceCopyBackend {
  const windows = process.platform === 'win32'
  // Why every copy platform: Unity editors and holders show in its process table.
  const processTable = copyPlatformOf(process.platform) !== null
  return createLocalWorkspaceCopyBackend(
    createWorkspaceCopyHost({
      removeTree: removeHostTree,
      listProcesses: processTable ? listCopyHostProcesses : undefined,
      listFolderHolders: windows
        ? readProcessesHoldingFolder
        : processTable
          ? readPosixFolderHolders
          : undefined,
      endProcess: processTable ? endWorkspaceCopyHolder : undefined
    })
  )
}

// Why: an SSH host's Orca server makes its copies over runtime RPC; one no server serves refuses as Git does.
function unservedRemoteBackend(connectionId: string): WorkspaceCopyBackend {
  const unavailable = (): Promise<never> => Promise.reject(new SshHostNotServedError(connectionId))
  return {
    readiness: unavailable,
    list: unavailable,
    create: unavailable,
    previewRemoval: unavailable,
    remove: unavailable,
    streams: unavailable,
    previewCopyUp: unavailable,
    copyUp: unavailable
  }
}

/** Picks where copies are made: this machine; an SSH host's Orca server makes its own. */
export function resolveWorkspaceCopyBackend(connectionId?: string | null): WorkspaceCopyBackend {
  if (connectionId) {
    return unservedRemoteBackend(connectionId)
  }
  localBackend ??= createLocalBackend()
  return localBackend
}
