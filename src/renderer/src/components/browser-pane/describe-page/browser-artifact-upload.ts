import type { ArtifactWriteRequest } from '../../../../../shared/artifacts/artifacts'
import { ARTIFACT_MAX_CONTENT_BYTES } from '../../../../../shared/artifacts/artifacts'
import { getRuntimePathBasename } from '../../../../../shared/file-access/cross-platform-path'
import { escapeLiteralPercent } from '#shared/file-links/file-uri-path'
import { ArtifactPublishPreparationError } from '@/components/artifacts/artifact-publish-flow'
import {
  canonicalArtifactFilePath,
  fileArtifactSourceKey,
  LOCAL_FILE_ARTIFACT_OWNER
} from '@/lib/files/artifacts/file-artifact-source-key'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'

export type ShareableBrowserArtifactFile = {
  fileName: string
  filePath: string
}

export function browserFileUrlToAbsolutePath(url: string): string | null {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'file:') {
      return null
    }
    const hostPrefix =
      parsed.hostname && parsed.hostname !== 'localhost' ? `//${parsed.hostname}` : ''
    const absolutePath = `${hostPrefix}${decodeURIComponent(escapeLiteralPercent(parsed.pathname))}`
    return canonicalArtifactFilePath(
      /^\/[A-Za-z]:\//.test(absolutePath) ? absolutePath.slice(1) : absolutePath
    )
  } catch {
    return null
  }
}

export function getShareableBrowserArtifactFile(url: string): ShareableBrowserArtifactFile | null {
  const filePath = browserFileUrlToAbsolutePath(url)
  if (!filePath || !/\.html?$/i.test(filePath)) {
    return null
  }
  const fileName = getRuntimePathBasename(filePath)
  return fileName ? { fileName, filePath } : null
}

export async function readBrowserHtmlArtifactRequest(url: string): Promise<ArtifactWriteRequest> {
  const file = getShareableBrowserArtifactFile(url)
  if (!file) {
    throw new ArtifactPublishPreparationError('unsupported')
  }
  try {
    const stat = await window.api.fs.stat({
      filePath: file.filePath,
      access: userNamedFileAccess(),
      wakeWslDistro: true
    })
    if (stat.isDirectory) {
      throw new ArtifactPublishPreparationError('unsupported')
    }
    if (stat.size > ARTIFACT_MAX_CONTENT_BYTES) {
      throw new ArtifactPublishPreparationError('too-large')
    }
    const result = await window.api.fs.readFile({
      filePath: file.filePath,
      access: userNamedFileAccess(),
      wakeWslDistro: true
    })
    if (result.isBinary) {
      throw new ArtifactPublishPreparationError('binary')
    }
    return {
      sourceKey: fileArtifactSourceKey(LOCAL_FILE_ARTIFACT_OWNER, file.filePath),
      content: result.content,
      contentType: 'text/html',
      fileName: file.fileName
    }
  } catch (error) {
    if (error instanceof ArtifactPublishPreparationError) {
      throw error
    }
    throw new ArtifactPublishPreparationError('unreadable', { cause: error })
  }
}
