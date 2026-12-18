import { runProcess } from '@topo/process-host'
import { app } from 'electron'
import { posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readMacosBundleId } from '../macos-permissions/macos-tcc-reset'
import { openPathWithSystemDefault } from '../system-default-open-path'
import { formatFileLinkLocation } from '../../shared/file-links/file-link-location'
import { isPositiveSafeInteger } from '../../shared/validation/positive-safe-integer'
import type { RuntimeFileOpenPosition } from '../../shared/file-access/runtime-editor-file-open'

// Bundles whose app accepts `--goto path:line:column` on its command line.
const GOTO_CAPABLE_MAC_APPS = new Set([
  'Cursor.app',
  'Visual Studio Code.app',
  'Visual Studio Code - Insiders.app'
])

// Why: folder names are the fast path; bundle ids survive vendor-renamed .app folders.
const CURSOR_MAC_BUNDLE_ID = 'com.todesktop.230313mzl4w4u92'

async function isGotoCapableMacApp(appPath: string): Promise<boolean> {
  if (GOTO_CAPABLE_MAC_APPS.has(posix.basename(appPath))) {
    return true
  }
  return (await readMacosBundleId(appPath)) === CURSOR_MAC_BUNDLE_ID
}

// Why: the location arrives over IPC, so check its shape rather than trust the type.
function isFileLocation(
  location: RuntimeFileOpenPosition | undefined
): location is RuntimeFileOpenPosition {
  return (
    isPositiveSafeInteger(location?.line) &&
    (location?.column === undefined || isPositiveSafeInteger(location.column))
  )
}

async function openInMacDefaultEditor(
  filePath: string,
  location: RuntimeFileOpenPosition | undefined
): Promise<boolean> {
  try {
    const { path: appPath } = await app.getApplicationInfoForProtocol(pathToFileURL(filePath).href)
    if (!(await isGotoCapableMacApp(appPath))) {
      return false
    }
    // Same `open -n -g` hand-off as the editor's CLI, minus its Node startup and `--env` forwarding.
    // The editor sees a desktop (non-Dock) open, so it reuses the file's window like a CLI open, and
    // the empty env keeps Topo's variables out while a cold start resolves the login-shell env.
    const result = await runProcess({
      program: '/usr/bin/open',
      args: [
        '-n',
        '-g',
        '-a',
        appPath,
        '--args',
        ...(location
          ? [
              '--goto',
              formatFileLinkLocation({
                pathText: filePath,
                line: location.line,
                column: location.column
              })
            ]
          : [filePath])
      ],
      env: {},
      timeoutMs: null
    })
    return result.code === 0
  } catch {
    return false
  }
}

/** Opens the file in its macOS default app only when that app is a VS Code-family editor. */
export async function openInDefaultCodeEditor(
  filePath: string,
  location: RuntimeFileOpenPosition | undefined
): Promise<boolean> {
  return (
    process.platform === 'darwin' &&
    (await openInMacDefaultEditor(filePath, isFileLocation(location) ? location : undefined))
  )
}

/** `shell.openPath` that keeps the line when the file's macOS default app is a VS Code-family editor. */
export async function openPathInDefaultApp(
  filePath: string,
  location: RuntimeFileOpenPosition | undefined
): Promise<string> {
  if (isFileLocation(location) && (await openInDefaultCodeEditor(filePath, location))) {
    return ''
  }
  return openPathWithSystemDefault(filePath)
}
