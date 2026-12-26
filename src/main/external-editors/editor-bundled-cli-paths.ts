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

function macAppShims(app: string, names: readonly string[]): string[] {
  return names.flatMap((name) =>
    listMacApplicationsPaths(posix.join(app, 'Contents/Resources/app/bin', name))
  )
}

function listCursorCliInstallPaths(command: string, platform: NodeJS.Platform): string[] {
  if ((command !== 'cursor' && command !== 'grok-build') || platform !== 'darwin') {
    return []
  }
  // Cursor installs as Grok Build.app after the rebrand and may bundle `cursor`, `grok-build`, or `code`.
  return command === 'grok-build'
    ? macAppShims('Grok Build.app', ['grok-build', 'cursor', 'code'])
    : [
        ...macAppShims('Cursor.app', ['cursor', 'code']),
        ...macAppShims('Grok Build.app', ['cursor', 'grok-build', 'code'])
      ]
}

/** An editor's bundled CLI, for GUI launches whose PATH lacks its optional shim (`code`, `zed`, `cursor`, `grok-build`). */
export function findBundledEditorCli(
  command: string,
  platform: NodeJS.Platform,
  fileExists: (path: string) => boolean
): string | null {
  if (platform === 'darwin' && command === 'webstorm') {
    return listMacApplicationsPaths('WebStorm.app/Contents/MacOS/webstorm').find(fileExists) ?? null
  }
  return (
    [
      ...listVsCodeCliInstallPaths(command, platform),
      ...listZedCliInstallPaths(command, platform),
      ...listCursorCliInstallPaths(command, platform)
    ].find((path) => fileExists(path)) ?? null
  )
}
