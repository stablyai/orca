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
  /** The same path under the repository root, which wins when the file exists. */
  rootPath?: string | null
): Promise<RendererRuntimeFilePreviewResult> {
  if (rootPath) {
    return readLocalImagePreview(rootPath, connectionId, runtimeContext, access).catch(() =>
      readLocalImagePreview(absolutePath, connectionId, runtimeContext, access)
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
      { preferBinaryBytes: true }
    )
  } catch (error) {
    return Promise.reject(error)
  }
}
