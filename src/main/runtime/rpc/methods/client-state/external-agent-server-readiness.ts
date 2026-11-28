import { homedir } from 'node:os'
import { join } from 'node:path'
import { openExternalCodexAppServerConnection } from '../../../../codex/app-server/codex-app-server-external-connection'
import { initializeCodexAppServerConnection } from '../../../../codex/app-server/codex-app-server-handshake'
import { openWindowsCodexSocket } from '../../../../codex/app-server/codex-app-server-windows-socket'
import { resolveCodexExternalSocketPath } from '../../../../codex/app-server/codex-external-socket-path'
import { resolveCodexCommandForSpawn } from '../../../../codex-cli/command'
import { verifyOpenCodeExternalServer } from '../../../../opencode/external/opencode-server-http'
import type { ExternalAgentServerSettings } from '../../../../../shared/agent-launch/choices/external-agent-server-settings'

async function verifyCodex(url: string): Promise<void> {
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex')
  const socketPath = await resolveCodexExternalSocketPath(url, codexHome)
  const windowsCommand =
    process.platform === 'win32' ? await resolveCodexCommandForSpawn() : undefined
  try {
    const connection = await openExternalCodexAppServerConnection(
      socketPath,
      {},
      windowsCommand
        ? (path) =>
            openWindowsCodexSocket(path, { command: windowsCommand, args: [], cwd: homedir() })
        : undefined
    )
    try {
      await initializeCodexAppServerConnection(connection, 5_000)
    } finally {
      await connection.close()
    }
  } catch {
    throw new Error('The configured Codex app server did not answer on its control socket.')
  }
}

export async function verifyExternalAgentServers(
  settings: ExternalAgentServerSettings,
  signal?: AbortSignal
): Promise<{ settings: ExternalAgentServerSettings }> {
  const { codexExternalAppServerSocket, openCodeExternalServerUrl } = settings
  await Promise.all([
    codexExternalAppServerSocket && verifyCodex(codexExternalAppServerSocket),
    openCodeExternalServerUrl &&
      verifyOpenCodeExternalServer(
        openCodeExternalServerUrl,
        process.env,
        signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : undefined
      ).catch(() => {
        throw new Error('The configured OpenCode server did not return authenticated readiness.')
      })
  ])
  return { settings: { codexExternalAppServerSocket, openCodeExternalServerUrl } }
}
