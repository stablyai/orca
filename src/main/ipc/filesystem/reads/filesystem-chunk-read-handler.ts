import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { readLocalFileRange } from '../../../filesystem/local-file-io/local-file-range-read'
import { validateFileRangeRequest } from '../../../../shared/file-content/file-range-read'
import { SshHostNotServedError } from '../../../providers/ssh-host-not-served-error'
import { resolveLocalFileRequestPath } from '../../../filesystem/access/local-file-access-resolution'
import type { LocalFileAccess } from '../../../../shared/file-access/local-file-access'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { readTellingWhenDistroRuns } from './refused-file-read'
import { guardWslFileRead } from './filesystem-guarded-read'

export function registerFilesystemChunkReadHandler(
  { store }: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle(
    'fs:readFileChunk',
    async (
      event,
      args: {
        filePath: string
        connectionId?: string
        access?: LocalFileAccess
        offset: number
        length: number
        wakeWslDistro?: boolean
      }
    ) => {
      validateFileRangeRequest(args.offset, args.length)
      if (args.connectionId) {
        throw new SshHostNotServedError(args.connectionId)
      }
      return readTellingWhenDistroRuns(store, () =>
        guardWslFileRead(
          args.filePath,
          (refresh) => resolveLocalFileRequestPath(args.filePath, args.access, store, refresh),
          (filePath) => readLocalFileRange(filePath, args.offset, args.length),
          { wake: args.wakeWslDistro === true, sender: event.sender, store }
        )
      )
    }
  )
}
