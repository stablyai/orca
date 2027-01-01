import type { PreloadApi } from '../../../../../preload/api-types'
import { MAX_REPO_ICON_UPLOAD_BYTES } from '#shared/repository/appearance/repo-icon'
import {
  repoIconPickFailure,
  type RepoIconPickResult
} from '#shared/repository/appearance/repo-icon-pick-failure-copy'
import { blobToBase64 } from '@/lib/clipboard/images/image-blob-png'
import { holdBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import { requireActiveEnvironment } from '../../runtime/client/web-runtime-session'
import { pickServerFolder } from '../../server-folder-picker/server-folder-picker'
import { resolveRuntimeFilePath } from '../workspaces/web-runtime-worktree-catalog'

async function pathExistsOnRuntime(path: string): Promise<boolean> {
  try {
    await resolveRuntimeFilePath(path)
    return true
  } catch {
    return false
  }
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
    pathsExist: (paths) => Promise.all(paths.map((path) => pathExistsOnRuntime(path))),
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
    // A folder on the server: the paths these callers save are read there.
    pickDirectory: async ({ defaultPath }) =>
      pickServerFolder(requireActiveEnvironment().id, defaultPath)
  }
}
