import type { PreloadApi } from '../../../../../preload/api-types'
import { holdBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import {
  OPEN_IN_APP_ICON_MAX_EDGE_PX,
  OPEN_IN_APP_ICON_MAX_UPLOAD_BYTES,
  sanitizeOpenInAppIconDataUrl
} from '../../../../../shared/editor/launch/open-in-applications'
import {
  openInAppIconPickFailure,
  type OpenInAppIconPickResult
} from '../../../../../shared/editor/launch/open-in-app-icon-pick'
import { resolveRuntimeFilePath } from '../workspaces/web-runtime-worktree-catalog'

const BROWSER_APP_ICON_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'ico'])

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
  const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
  if (!BROWSER_APP_ICON_EXTENSIONS.has(extension)) {
    return openInAppIconPickFailure('unsupportedFormat')
  }
  if (file.size > OPEN_IN_APP_ICON_MAX_UPLOAD_BYTES) {
    return openInAppIconPickFailure('tooLarge')
  }

  const objectUrl = URL.createObjectURL(file)
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image()
      element.onload = () => resolve(element)
      element.onerror = () => reject(new Error('undecodable'))
      element.src = objectUrl
    })
    if (image.naturalWidth <= 0 || image.naturalHeight <= 0) {
      return openInAppIconPickFailure('undecodable')
    }
    const scale = Math.min(
      1,
      OPEN_IN_APP_ICON_MAX_EDGE_PX / Math.max(image.naturalWidth, image.naturalHeight)
    )
    const width = Math.max(1, Math.round(image.naturalWidth * scale))
    const height = Math.max(1, Math.round(image.naturalHeight * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) {
      return openInAppIconPickFailure('undecodable')
    }
    context.drawImage(image, 0, 0, width, height)
    const dataUrl = sanitizeOpenInAppIconDataUrl(canvas.toDataURL('image/png'))
    return dataUrl ? { dataUrl, fileName: file.name } : openInAppIconPickFailure('undecodable')
  } catch {
    return openInAppIconPickFailure('undecodable')
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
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
