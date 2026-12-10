import type {
  DocPreviewFileAccessResult,
  DocPreviewFileChunk
} from '../../../shared/document-preview/doc-preview-file-access'
import type { RuntimeDocPreviewReadParams } from './doc-preview-runtime-read-contract'

export type DocPreviewLocalRuntime = {
  readDocPreviewFile: (
    worktreeSelector: string,
    relativePath: string,
    entryRelativePath: string,
    implicitRootRelativePath: string | null,
    authorizedRootRelativePaths: string[]
  ) => Promise<DocPreviewFileAccessResult>
  readDocPreviewChunk: (
    worktreeSelector: string,
    relativePath: string,
    entryRelativePath: string,
    implicitRootRelativePath: string | null,
    authorizedRootRelativePaths: string[],
    offset: number,
    length: number,
    media?: boolean
  ) => Promise<DocPreviewFileChunk>
}

const LOCAL_RUNTIME_NOT_READY_MESSAGE = 'Local document preview runtime is not ready.'

let localRuntime: DocPreviewLocalRuntime | null = null

export function setDocPreviewLocalRuntime(runtime: DocPreviewLocalRuntime | null): void {
  localRuntime = runtime
}

export async function readLocalDocPreviewFile(
  params: RuntimeDocPreviewReadParams
): Promise<DocPreviewFileAccessResult> {
  if (!localRuntime) {
    throw new Error(LOCAL_RUNTIME_NOT_READY_MESSAGE)
  }
  return localRuntime.readDocPreviewFile(
    params.worktree,
    params.relativePath,
    params.entryRelativePath,
    params.implicitRootRelativePath,
    params.authorizedRootRelativePaths
  )
}

export async function readLocalDocPreviewChunk(
  params: RuntimeDocPreviewReadParams,
  offset: number,
  length: number,
  media = false
): Promise<DocPreviewFileChunk> {
  if (!localRuntime) {
    throw new Error(LOCAL_RUNTIME_NOT_READY_MESSAGE)
  }
  return localRuntime.readDocPreviewChunk(
    params.worktree,
    params.relativePath,
    params.entryRelativePath,
    params.implicitRootRelativePath,
    params.authorizedRootRelativePaths,
    offset,
    length,
    media
  )
}
