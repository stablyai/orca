import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

function listMacApplicationsPaths(bundleRelativePath: string): string[] {
  return [
    posix.join('/Applications', bundleRelativePath),
    posix.join(homedir(), 'Applications', bundleRelativePath)
  ]
}

function listVsCodeCliInstallPaths(command: string, platform: NodeJS.Platform): string[] {
  if (command !== 'code' && command !== 'code-insiders') {
    return []
  }
  const insiders = command === 'code-insiders'
  if (platform === 'darwin') {
    // The bundled macOS CLI is named `code` for both stable and Insiders.
    return listMacApplicationsPaths(
      posix.join(
        insiders ? 'Visual Studio Code - Insiders.app' : 'Visual Studio Code.app',
        'Contents/Resources/app/bin/code'
      )
    )
  }
  if (platform === 'win32') {
    const cli = win32.join(
      insiders ? 'Microsoft VS Code Insiders' : 'Microsoft VS Code',
      'bin',
      `${command}.cmd`
    )
    const { LOCALAPPDATA, ProgramFiles } = process.env
    return [
      ...(LOCALAPPDATA ? [win32.join(LOCALAPPDATA, 'Programs', cli)] : []),
      ...(ProgramFiles ? [win32.join(ProgramFiles, cli)] : [])
    ]
  }
  // Linux packages link /usr/bin or /snap/bin, which PATH resolution already covers.
  return []
}

function listZedCliInstallPaths(command: string, platform: NodeJS.Platform): string[] {
  // Linux installs link `zed` into ~/.local/bin, which PATH resolution already covers.
  if (command !== 'zed' || platform !== 'darwin') {
    return []
  }
  // Zed's Install CLI symlinks `zed` to this binary, which locates its app bundle from its own path.
  return ['Zed.app', 'Zed Preview.app', 'Zed Nightly.app'].flatMap((app) =>
    listMacApplicationsPaths(posix.join(app, 'Contents/MacOS/cli'))
  )
}

function listPositronCliInstallPaths(command: string, platform: NodeJS.Platform): string[] {
  if (command !== 'positron') {
    return []
  }
  if (platform === 'darwin') {
    return listMacApplicationsPaths(posix.join('Positron.app', 'Contents/Resources/app/bin/code'))
  }
  if (platform === 'win32') {
    const cli = win32.join('Positron', 'bin', 'positron.cmd')
    const { LOCALAPPDATA, ProgramFiles } = process.env
    return [
      ...(LOCALAPPDATA ? [win32.join(LOCALAPPDATA, 'Programs', cli)] : []),
      ...(ProgramFiles ? [win32.join(ProgramFiles, cli)] : [])
    ]
  }
  return []
}

/** An editor's bundled CLI, for GUI launches whose PATH lacks its optional shim (`code`, `zed`, `positron`). */
export function findBundledEditorCli(
  command: string,
  platform: NodeJS.Platform,
  fileExists: (path: string) => boolean
): string | null {
  return (
    [
      ...listVsCodeCliInstallPaths(command, platform),
      ...listZedCliInstallPaths(command, platform),
      ...listPositronCliInstallPaths(command, platform)
    ].find((path) => fileExists(path)) ?? null
  )
}
