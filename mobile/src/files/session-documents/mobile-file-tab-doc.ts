import { mobileTaskFilePath } from './mobile-task-file-path'
import {
  mobileFileMedia,
  mobileImageFileMedia,
  playableMobileFileMedia,
  type MobileFileMedia
} from '../media/mobile-file-media'
import { buildImageDataUri } from '#shared/file-preview/image-data-uri'
import { classifyMobileArtifact } from '../preview/mobile-artifact-kind'
import { readMobileHtmlFileViaChunks } from '../preview/mobile-html-chunk-read'
import { isCachedHtmlPagePastSingleRead } from '../preview/mobile-html-page-cache'
import { isFileTooLargePreviewRefusal } from '../preview/mobile-file-preview-response'
import {
  buildMobileDiffLines,
  type MobileDiffLine
} from '../../source-control/review/diff-state/mobile-diff-lines'
import { mobileDiffImageDataUri } from './mobile-diff-image-preview'
import {
  fileTabDiffRead,
  fileTabImageRead,
  fileTabTextRead,
  type MobileFileTabDocRpcSender
} from './mobile-file-tab-doc-operations'

// Keep the ready document shape outside the route so its loader stays testable without Expo.
type MobileFileTabDoc =
  | { status: 'ready'; kind: 'media'; media: MobileFileMedia }
  | { status: 'ready'; kind: 'file'; content: string; truncated: boolean; byteLength: number }
  | { status: 'ready'; kind: 'diff'; lines: MobileDiffLine[]; truncated: boolean }
  | { status: 'ready'; kind: 'image'; dataUri: string }
  | { status: 'ready'; kind: 'html'; content: string; truncated: boolean; byteLength: number }
  | { status: 'ready'; kind: 'svg'; content: string; truncated: boolean; byteLength: number }

type MobileFileTabDocRequest = {
  worktreeId: string
  relativePath: string
  diffSource?: 'staged' | 'unstaged' | 'branch' | 'commit'
  oldPath?: string
  stagedInSubmodule?: boolean
  ignoreTrimWhitespace?: boolean
  /** The user opened or refreshed this diff, so it may start a stopped WSL distro. */
  wakeWslDistro?: boolean
  /** Stops a long chunked HTML read once the tab is re-read. */
  isCurrent?: () => boolean
}

export async function resolveMobileFileTabDoc(
  client: MobileFileTabDocRpcSender,
  request: MobileFileTabDocRequest
): Promise<MobileFileTabDoc> {
  const worktree = `id:${request.worktreeId}`
  const { relativePath } = request
  if (request.diffSource === 'staged' || request.diffSource === 'unstaged') {
    const reply = await fileTabDiffRead.request(client, {
      worktree,
      filePath: relativePath,
      staged: request.diffSource === 'staged',
      ...(request.diffSource === 'staged' && request.stagedInSubmodule
        ? { stagedInSubmodule: true }
        : {}),
      ...(request.diffSource === 'staged' && request.oldPath ? { oldPath: request.oldPath } : {}),
      ...(request.wakeWslDistro ? { wakeWslDistro: true } : {})
    })
    if (!reply.ok && reply.error?.code === 'diff_too_large') {
      throw new Error('file_too_large')
    }
    const result = fileTabDiffRead.interpret(reply)
    if (result.kind !== 'text') {
      const dataUri = mobileDiffImageDataUri(result)
      if (dataUri) {
        return { status: 'ready', kind: 'image', dataUri }
      }
      if (result.modifiedDeleted !== true) {
        const media = playableMobileFileMedia(request.worktreeId, relativePath)
        if (media) {
          media.relativePath = await mobileTaskFilePath(client, request.worktreeId, relativePath)
          return { status: 'ready', kind: 'media', media }
        }
      }
      throw new Error(result.tooLarge ? 'file_too_large' : 'binary_file')
    }
    if (result.largeDiffRenderLimit?.limited) {
      throw new Error('file_too_large')
    }
    const diff = buildMobileDiffLines(result.originalContent, result.modifiedContent, {
      ignoreTrimWhitespace: request.ignoreTrimWhitespace
    })
    return { status: 'ready', kind: 'diff', lines: diff.lines, truncated: diff.truncated }
  }

  const media = mobileFileMedia(request.worktreeId, relativePath)
  if (media) {
    return { status: 'ready', kind: 'media', media }
  }
  const artifactKind = classifyMobileArtifact(relativePath)
  if (artifactKind === 'image') {
    const preview = await fileTabImageRead.request(client, { worktree, relativePath })
    if (!preview.ok && isFileTooLargePreviewRefusal(preview.error)) {
      const largeImage = mobileImageFileMedia({
        source: 'worktree',
        worktreeId: request.worktreeId,
        relativePath
      })
      if (largeImage) {
        return { status: 'ready', kind: 'media', media: largeImage }
      }
    }
    const result = fileTabImageRead.interpret(preview)
    const dataUri = result.isImage ? buildImageDataUri(result.mimeType, result.content) : null
    if (!dataUri) {
      throw new Error('binary_file')
    }
    return { status: 'ready', kind: 'image', dataUri }
  }

  const htmlTarget = { worktreeId: request.worktreeId, relativePath }
  // A cached page still past the single read skips files.read; any failure falls back to it.
  const cachedWhole =
    artifactKind === 'html' &&
    (await isCachedHtmlPagePastSingleRead(client, htmlTarget, request.isCurrent))
      ? await readMobileHtmlFileViaChunks(client, htmlTarget, {
          isCurrent: request.isCurrent
        }).catch((error: unknown) => {
          if (request.isCurrent?.() === false) {
            throw error
          }
          return null
        })
      : null
  if (cachedWhole?.status === 'ready') {
    return {
      status: 'ready',
      kind: 'html',
      content: cachedWhole.content,
      truncated: false,
      byteLength: cachedWhole.byteLength
    }
  }
  const reply = await fileTabTextRead.request(client, { worktree, relativePath })
  const result = fileTabTextRead.interpret(reply)
  if (artifactKind === 'html') {
    if (result.truncated) {
      const whole =
        cachedWhole ??
        (await readMobileHtmlFileViaChunks(client, htmlTarget, {
          isCurrent: request.isCurrent
        }).catch(() => null))
      if (whole?.status === 'ready') {
        return {
          status: 'ready',
          kind: 'html',
          content: whole.content,
          truncated: false,
          byteLength: whole.byteLength
        }
      }
      // A cut-off page renders blank or broken; show its source with the truncation note instead.
      return {
        status: 'ready',
        kind: 'file',
        content: result.content,
        truncated: true,
        byteLength: result.byteLength
      }
    }
    return {
      status: 'ready',
      kind: 'html',
      content: result.content,
      truncated: false,
      byteLength: result.byteLength
    }
  }
  return {
    status: 'ready',
    kind: artifactKind === 'vector' ? 'svg' : 'file',
    content: result.content,
    truncated: result.truncated,
    byteLength: result.byteLength
  }
}
