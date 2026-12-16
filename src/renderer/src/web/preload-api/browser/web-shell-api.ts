import type { PreloadApi } from '../../../../../preload/api-types'
import { holdBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import { AGENT_ICON_ACCEPT, agentIconFromFile } from './web-agent-icon-pick'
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
function pickBrowserFiles(options: { single?: boolean; accept?: string } = {}): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = options.single !== true
    if (options.accept) {
      input.accept = options.accept
    }
    input.addEventListener('change', () => resolve(Array.from(input.files ?? [])), { once: true })
    input.addEventListener('cancel', () => resolve([]), { once: true })
    input.click()
  })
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
    // The image is stored as a data URL in settings, so a browser can pick it as well as the app.
    pickAgentIconImage: async () => {
      const [file] = await pickBrowserFiles({ single: true, accept: AGENT_ICON_ACCEPT })
      return file ? agentIconFromFile(file) : null
    },
    pickAudio: () => Promise.resolve(null),
    pickDirectory: () => Promise.resolve(null)
  }
}
