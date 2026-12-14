import type { PreloadApi } from '../../../../../preload/api-types'
import { MAX_REPO_ICON_UPLOAD_BYTES } from '#shared/repository/appearance/repo-icon'
import {
  repoIconPickFailure,
  type RepoIconPickResult
} from '#shared/repository/appearance/repo-icon-pick-failure-copy'
import { blobToBase64 } from '@/lib/clipboard/images/image-blob-png'
import { relativePathInsideRoot } from '../../../../../shared/file-access/cross-platform-path'
import {
  validatePathExistenceBatch,
  type ShellPathExistence
} from '../../../../../shared/file-access/path-existence-batch'
import type { Worktree } from '../../../../../shared/worktree/types'
import { holdBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import { toRuntimeWorktreeSelector } from '../../../runtime/rpc/targets/runtime-worktree-selector'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import {
  isMissingPathError,
  listAllRuntimeDetectedWorktrees
} from '../workspaces/web-runtime-worktree-catalog'

const PATH_EXISTENCE_CONCURRENCY = 8

function matchRuntimeFilePath(
  worktrees: readonly Worktree[],
  filePath: string
): { worktree: Worktree; relativePath: string } | null {
  let best: { worktree: Worktree; relativePath: string } | null = null
  for (const worktree of worktrees) {
    const relativePath = relativePathInsideRoot(worktree.path, filePath)
    if (relativePath !== null && (!best || worktree.path.length > best.worktree.path.length)) {
      best = { worktree, relativePath }
    }
  }
  return best
}

async function statResolvedPath(
  file: { worktree: Worktree; relativePath: string } | null
): Promise<boolean> {
  if (!file) {
    return false
  }
  try {
    await callRuntimeResult('files.stat', {
      worktree: toRuntimeWorktreeSelector(file.worktree.id),
      relativePath: file.relativePath
    })
    return true
  } catch (error) {
    if (isMissingPathError(error)) {
      return false
    }
    throw error
  }
}

async function pathExistsOnRuntime(path: string): Promise<boolean> {
  const worktrees = await listAllRuntimeDetectedWorktrees()
  return statResolvedPath(matchRuntimeFilePath(worktrees, path))
}

async function pathsExistOnRuntime(paths: string[]): Promise<ShellPathExistence[]> {
  validatePathExistenceBatch(paths)
  if (paths.length === 0) {
    return []
  }
  const worktrees = await listAllRuntimeDetectedWorktrees()
  const uniquePaths: string[] = []
  const indexByPath = new Map<string, number>()
  const slotIndexes = paths.map((path) => {
    const existing = indexByPath.get(path)
    if (existing !== undefined) {
      return existing
    }
    const next = uniquePaths.length
    indexByPath.set(path, next)
    uniquePaths.push(path)
    return next
  })

  const uniqueResults = Array.from<ShellPathExistence>({ length: uniquePaths.length })
  let nextIndex = 0
  const worker = async (): Promise<void> => {
    while (nextIndex < uniquePaths.length) {
      const index = nextIndex
      nextIndex += 1
      try {
        uniqueResults[index] = await statResolvedPath(
          matchRuntimeFilePath(worktrees, uniquePaths[index]!)
        )
      } catch (error) {
        uniqueResults[index] = {
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  }
  const workerCount = Math.min(PATH_EXISTENCE_CONCURRENCY, uniquePaths.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  return slotIndexes.map((index) => uniqueResults[index]!)
}

/** The browser's file picker; resolves empty when the user cancels it. */
function pickBrowserFiles(options: { multiple: boolean; accept?: string }): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = options.multiple
    input.accept = options.accept ?? ''
    input.addEventListener('change', () => resolve(Array.from(input.files ?? [])), { once: true })
    input.addEventListener('cancel', () => resolve([]), { once: true })
    input.click()
  })
}

/** Follows the desktop's `shell:pickRepoIconImage`, for a file the browser picked. */
async function pickRepoIconImage(): Promise<RepoIconPickResult> {
  const [file] = await pickBrowserFiles({ multiple: false, accept: 'image/png,.png' })
  if (!file) {
    return null
  }
  // Why: `accept` is only a hint, and a browser may report no type for a .png.
  if (file.type ? file.type !== 'image/png' : !/\.png$/i.test(file.name)) {
    return repoIconPickFailure('notPng')
  }
  if (file.size > MAX_REPO_ICON_UPLOAD_BYTES) {
    return repoIconPickFailure('tooLarge')
  }
  return { dataUrl: `data:image/png;base64,${await blobToBase64(file)}`, fileName: file.name }
}

export function createShellApi(): NonNullable<Partial<PreloadApi>['shell']> {
  const openResult = { ok: true } as const
  return {
    openPath: (path) =>
      Promise.resolve(window.open(path, '_blank', 'noopener,noreferrer') as never),
    openInFileManager: () => Promise.resolve(openResult),
    openInExternalEditor: () => Promise.resolve(openResult),
    openUrl: (url) => Promise.resolve(window.open(url, '_blank', 'noopener,noreferrer') as never),
    openFilePath: () => Promise.resolve(false),
    openFileUri: (uri) => {
      window.open(uri, '_blank', 'noopener,noreferrer')
      return Promise.resolve('opened')
    },
    pathExists: async (path) => pathExistsOnRuntime(path),
    // Without this the fallback proxy answers `undefined` and the caller's batch rejects.
    pathsExist: (paths) => pathsExistOnRuntime(paths),
    pickAttachment: () => Promise.resolve(null),
    // Tokens for the picked files, which the chat upload reads; a browser has no file paths.
    pickAttachments: async () =>
      holdBrowserAttachmentFiles(await pickBrowserFiles({ multiple: true })),
    // The picture types the desktop picker offers.
    pickImage: async () => {
      const accept = '.png,.jpg,.jpeg,.gif,.webp,.svg,.bmp,.ico'
      const picked = await pickBrowserFiles({ multiple: false, accept })
      return holdBrowserAttachmentFiles(picked)[0] ?? null
    },
    pickRepoIconImage,
    pickAudio: () => Promise.resolve(null),
    pickDirectory: () => Promise.resolve(null)
  }
}
