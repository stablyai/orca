import { win32 } from 'node:path'
import { runProcess } from '@orca/process-host'
import { windowsPowerShellPath, windowsSystemRoot } from '@orca/process-host/windows-system-binary'

/** Codex resolves ProgramData through the OS known folder, independently of launch env overrides. */
export async function codexSystemConfigPath(): Promise<string> {
  if (process.platform !== 'win32') {
    return '/etc/codex/config.toml'
  }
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
