import type { IpcHandleRegistrar } from '../lazy-ipc-group'
import type { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import type { RemoteBrowseResult } from '../../ssh/filesystem/ssh-remote-directory-browse'

export function registerSshBrowseHandler(
  ipc: IpcHandleRegistrar,
  getConnectionManager: () => SshConnectionManager | null
): void {
  ipc.handle(
    'ssh:browseDir',
    async (_event, args: { targetId: string; dirPath: string }): Promise<RemoteBrowseResult> => {
      const { browseSshDirectory } =
        await import('../../ssh/filesystem/ssh-remote-directory-browse')
      return browseSshDirectory(getConnectionManager(), args.targetId, args.dirPath)
    }
  )
}
