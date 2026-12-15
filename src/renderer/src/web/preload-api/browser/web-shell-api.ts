import type { PreloadApi } from '../../../../../preload/api-types'
import { encodeBrowserImageBytesToOpenInIconPng } from '@/lib/files/os-open/open-in-app-icon-encode'
import { holdBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import { OPEN_IN_APP_ICON_MAX_UPLOAD_BYTES } from '../../../../../shared/editor/launch/open-in-applications'
import {
  OPEN_IN_APP_ICON_MIME_BY_EXTENSION,
  normalizeOpenInAppIconExtension,
  openInAppIconPickFailure,
  validateOpenInAppIconHeader,
  type OpenInAppIconPickResult
} from '../../../../../shared/editor/launch/open-in-app-icon-pick'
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
function pickBrowserFiles(options: { multiple?: boolean; accept?: string } = {}): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = options.multiple ?? true
    if (options.accept) {
      input.accept = options.accept
    }
    input.addEventListener('change', () => resolve(Array.from(input.files ?? [])), { once: true })
    input.addEventListener('cancel', () => resolve([]), { once: true })
    input.click()
  })
}

async function pickBrowserOpenInAppIcon(): Promise<OpenInAppIconPickResult> {
  const [file] = await pickBrowserFiles({
    multiple: false,
    accept: '.png,.jpg,.jpeg,.webp,.ico,image/png,image/jpeg,image/webp,image/x-icon'
  })
  if (!file) {
    return null
  }
  const dotIndex = file.name.lastIndexOf('.')
  const extension =
    dotIndex > 0 ? normalizeOpenInAppIconExtension(file.name.slice(dotIndex + 1)) : null
  if (!extension) {
    return openInAppIconPickFailure('unsupportedFormat')
  }
  if (file.size > OPEN_IN_APP_ICON_MAX_UPLOAD_BYTES) {
    return openInAppIconPickFailure('tooLarge')
  }

  const bytes = await file
    .arrayBuffer()
    .then((buffer) => new Uint8Array(buffer))
    .catch(() => null)
  if (!bytes) {
    return openInAppIconPickFailure('undecodable')
  }

  const headerFailure = validateOpenInAppIconHeader(bytes, extension)
  if (headerFailure) {
    return headerFailure
  }

  const dataUrl = await encodeBrowserImageBytesToOpenInIconPng(
    bytes,
    OPEN_IN_APP_ICON_MIME_BY_EXTENSION[extension]
  )
  return dataUrl ? { dataUrl, fileName: file.name } : openInAppIconPickFailure('undecodable')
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
    pickAttachments: async () => holdBrowserAttachmentFiles(await pickBrowserFiles()),
    pickImage: () => Promise.resolve(null),
    pickRepoIconImage: () => Promise.resolve(null),
    pickOpenInAppIcon: () => pickBrowserOpenInAppIcon(),
    pickAudio: () => Promise.resolve(null),
    pickDirectory: () => Promise.resolve(null)
  }
}
