import { shell } from 'electron'
import { spawnProcess } from '@orca/process-host'

/**
 * Reveals `targetPath` in the OS file manager.
 *
 * On macOS, Electron's `shell.showItemInFolder` (backed by
 * `NSWorkspace.activateFileViewerSelectingURLs`) often reveals the file in a
 * Finder window behind Orca without bringing Finder to the foreground under
 * macOS Cooperative Activation. Spawning `/usr/bin/open -a Finder` brings
 * Finder to the front via LaunchServices without requiring Automation or
 * Accessibility permissions.
 */
export function revealItemInFolder(
  targetPath: string,
  options: {
    platform?: NodeJS.Platform
    showItemInFolder?: (fullPath: string) => void
  } = {}
): void {
  const platform = options.platform ?? process.platform
  const reveal =
    options.showItemInFolder ?? ((fullPath: string) => shell.showItemInFolder(fullPath))
  reveal(targetPath)

  if (platform !== 'darwin') {
    return
  }

  try {
    const child = spawnProcess({
      program: '/usr/bin/open',
      args: ['-a', 'Finder'],
      detached: true,
      stdio: 'ignore'
    })
    child.on('error', () => {
      // Best-effort foreground activation; the file was already revealed.
    })
    child.unref()
  } catch {
    // Best-effort foreground activation; the file was already revealed.
  }
}
