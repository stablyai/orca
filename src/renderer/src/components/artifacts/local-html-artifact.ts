import { dirname, joinPath } from '@/lib/path'
import type { LocalFileAccess } from '../../../../shared/file-access/local-file-access'
import type { ArtifactWriteRequest } from '../../../../shared/artifacts/artifacts'
import { MAX_FILE_RANGE_READ_BYTES } from '../../../../shared/file-content/file-range-read'
import type { DirEntry } from '../../../../shared/file-listing/directory-entry'
import { bundleHtmlAssets } from './html-artifact-assets'
import type { PreparedArtifactRequest } from './artifact-publish-flow'
import { translate } from '@/i18n/i18n'

export async function prepareLocalHtmlArtifact(
  request: ArtifactWriteRequest,
  documentPath: string
): Promise<ArtifactWriteRequest | PreparedArtifactRequest> {
  const access: LocalFileAccess = { kind: 'document-resource', documentPath, folderOnly: true }
  const folders = new Map<string, DirEntry[]>()
  const { content, included, omitted, headOffset } = await bundleHtmlAssets(
    request.content,
    request.fileName,
    async (path, maxBytes) => {
      let filePath = dirname(documentPath)
      for (const part of path.split('/')) {
        let entries = folders.get(filePath)
        if (!entries) {
          entries = await window.api.fs.readDir({ dirPath: filePath, followSymlinks: false })
          folders.set(filePath, entries)
        }
        if (!entries.some((e) => e.name === part && !e.isSymlink)) {
          return null
        }
        filePath = joinPath(filePath, part)
      }
      const { size, isDirectory } = await window.api.fs.stat({ filePath, access })
      if (isDirectory || !size || size > maxBytes) {
        return null
      }
      const bytes = new Uint8Array(size)
      for (let offset = 0; offset < size;) {
        const chunk = await window.api.fs.readFileChunk({
          filePath,
          access,
          offset,
          length: Math.min(size - offset, MAX_FILE_RANGE_READ_BYTES)
        })
        if (!chunk.bytesRead || chunk.size !== size) {
          return null
        }
        const data = atob(chunk.contentBase64)
        for (let i = 0; i < data.length; i++) {
          bytes[offset++] = data.charCodeAt(i)
        }
      }
      return bytes
    }
  )
  const prepared = { ...request, content }
  if (!included.size && !omitted.size) {
    return prepared
  }
  const lines: string[] = []
  if (omitted.size) {
    lines.push(
      translate(
        'auto.components.artifacts.ArtifactPublishButton.skippedAssets',
        'Not included. Some links or media may fail'
      ),
      ...omitted
    )
  }
  if (included.size) {
    lines.push(
      translate(
        'auto.components.artifacts.ArtifactPublishButton.publicAssets',
        'These local files will also be public'
      ),
      ...included
    )
  }
  lines.push(
    translate(
      'auto.components.artifacts.ArtifactPublishButton.dynamicAssets',
      'Only static references are checked. The total limit is 10 MiB.'
    )
  )
  return { request: prepared, notice: lines.join('\n'), assetReview: { headOffset } }
}
