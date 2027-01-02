import { runProcess } from '@orca/process-host'
import { app } from 'electron'
import { posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readMacosBundleId } from '../macos-permissions/macos-tcc-reset'
import { openPathWithSystemDefault } from '../system-default-open-path'
import { formatFileLinkLocation } from '#shared/file-links/file-link-location'
import { isPositiveSafeInteger } from '#shared/validation/positive-safe-integer'
import type { RuntimeFileOpenPosition } from '#shared/file-access/runtime-editor-file-open'

// Bundles whose app accepts `--goto path:line:column` on its command line.
const GOTO_CAPABLE_MAC_APPS = new Set([
  'Cursor.app',
  'Visual Studio Code.app',
  'Visual Studio Code - Insiders.app'
])

// Why: folder names are the fast path; bundle ids survive vendor-renamed .app folders.
const CURSOR_MAC_BUNDLE_ID = 'com.todesktop.230313mzl4w4u92'
const WINC_MAC_BUNDLE_ID = 'com.deeix.winc'

async function isGotoCapableMacApp(appPath: string): Promise<boolean> {
  if (GOTO_CAPABLE_MAC_APPS.has(posix.basename(appPath))) {
    return true
  }
  const bundleId = await readMacosBundleId(appPath)
  return bundleId === CURSOR_MAC_BUNDLE_ID || bundleId === WINC_MAC_BUNDLE_ID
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
    // A fresh process receives --args even when the editor is running and can hand off to it.
    // Keep Orca's environment out of the editor on cold starts.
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

/** Opens the file only when its macOS default app is a supported code editor. */
export async function openInDefaultCodeEditor(
  filePath: string,
  location: RuntimeFileOpenPosition | undefined
): Promise<boolean> {
  return (
    process.platform === 'darwin' &&
    (await openInMacDefaultEditor(filePath, isFileLocation(location) ? location : undefined))
  )
}

/** Preserve the location in supported macOS editors, falling back to the system opener. */
export async function openPathInDefaultApp(
  filePath: string,
  location: RuntimeFileOpenPosition | undefined
): Promise<string> {
  if (isFileLocation(location) && (await openInDefaultCodeEditor(filePath, location))) {
    return ''
  }
  return openPathWithSystemDefault(filePath)
}
