import { win32 } from 'node:path'
import { runProcess } from '@orca/process-host'
import { windowsPowerShellPath, windowsSystemRoot } from '@orca/process-host/windows-system-binary'

let resolvedWindowsPath: string | undefined
let pendingWindowsPath: Promise<string> | undefined

async function resolveWindowsPath(): Promise<string> {
  const root = windowsSystemRoot()
  const result = await runProcess({
    program: windowsPowerShellPath(),
    cwd: root,
    env: { SystemRoot: root, windir: root },
    args: [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Console]::Write([Environment]::GetFolderPath('CommonApplicationData'))"
    ],
    timeoutMs: 4_000,
    maxOutputBytes: 32_768
  })
  const folder = result.stdout.replace(/^\uFEFF/, '')
  if (
    result.code !== 0 ||
    result.timedOut ||
    result.outputTruncated ||
    !/^[A-Za-z]:\\/.test(folder) ||
    /[\r\n\0\uFFFD]/.test(folder)
  ) {
    throw new Error('Agent access: the Windows system configuration directory is unverified.')
  }
  return win32.join(folder, 'OpenAI', 'Codex', 'config.toml')
}

/** Cache only the trusted OS location; every admission still reads current configuration contents. */
export async function codexSystemConfigPath(): Promise<string> {
  if (process.platform !== 'win32') {
    return '/etc/codex/config.toml'
  }
  if (resolvedWindowsPath !== undefined) {
    return resolvedWindowsPath
  }
  pendingWindowsPath ??= resolveWindowsPath()
    .then((path) => (resolvedWindowsPath = path))
    .finally(() => {
      pendingWindowsPath = undefined
    })
  return pendingWindowsPath
}
