import { realpath } from 'node:fs/promises'
import { isAbsolute, join, normalize } from 'node:path'
import { isCodexExternalAppServerSocket } from '../../../shared/agent-launch/choices/external-agent-server-settings'

export async function resolveCodexExternalSocketPath(
  url: string,
  codexHome: string
): Promise<string> {
  if (!isCodexExternalAppServerSocket(url)) {
    throw new Error('Invalid Codex app-server socket.')
  }
  const explicitPath = url.slice('unix://'.length)
  const path = explicitPath
    ? normalize(
        process.platform === 'win32' ? explicitPath.replace(/^\/(?=[A-Za-z]:\/)/, '') : explicitPath
      )
    : join(
        await realpath(codexHome).catch(() => codexHome),
        'app-server-control',
        'app-server-control.sock'
      )
  if (!isAbsolute(path)) {
    throw new Error('The Codex socket path must be absolute.')
  }
  return path
}
