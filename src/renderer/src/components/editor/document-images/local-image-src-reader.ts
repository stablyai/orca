import type { LocalFileAccess } from '../../../../../shared/file-access/local-file-access'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { readRuntimeFilePreview } from '@/runtime/files/reads/runtime-file-read-client'
import type { RendererRuntimeFilePreviewResult } from '@/runtime/files/reads/runtime-paged-file-read'

export function readLocalImagePreview(
  absolutePath: string,
  connectionId?: string | null,
  runtimeContext?: Omit<RuntimeFileOperationArgs, 'connectionId'> & {
    connectionId?: string | null
  },
  access?: LocalFileAccess,
  /** `rootPath` is the same path under the repository root, which wins when the file exists. */
  { rootPath, isWanted }: { rootPath?: string | null; isWanted?: () => boolean } = {}
): Promise<RendererRuntimeFilePreviewResult> {
  if (rootPath) {
    const read = (path: string): Promise<RendererRuntimeFilePreviewResult> =>
      readLocalImagePreview(path, connectionId, runtimeContext, access, { isWanted })
    return read(rootPath).catch((error: unknown) =>
      isWanted?.() === false ? Promise.reject(error) : read(absolutePath)
    )
  }
  try {
    if (!runtimeContext) {
      return window.api.fs.readFile({
        filePath: absolutePath,
        connectionId: connectionId ?? undefined,
        ...(access && !connectionId ? { access } : {})
      })
    }
    return readRuntimeFilePreview(
      { ...runtimeContext, connectionId: runtimeContext.connectionId ?? connectionId ?? undefined },
      absolutePath,
      access,
      { preferBinaryBytes: true, isWanted }
    )
  } catch (error) {
    return Promise.reject(error)
  }
}
