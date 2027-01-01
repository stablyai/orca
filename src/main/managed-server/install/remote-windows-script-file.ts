import { randomUUID } from 'node:crypto'
import { execHostCommand } from '../../ssh/remote-exec/remote-host-exec'
import { powerShellScriptFileCommand } from '../../ssh/remote-exec/ssh-remote-powershell'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { writeRemoteInstallFile } from './upload/remote-install-transfers'
import type { RemoteInstallTransport } from './remote-install-transport'

/** cmd.exe refuses a command line over 8,191 characters, so a longer script travels as a file that a short command reads, deletes and runs. */
export async function runWindowsScriptFile(
  conn: RemoteInstallTransport,
  host: RemoteHostPlatform,
  script: string,
  /** Must already exist on the host. */
  stagingDir: string,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<string> {
  const scriptPath = joinRemotePath(host, stagingDir, `orca-script-${randomUUID()}.txt`)
  await writeRemoteInstallFile(conn, host, scriptPath, script, { signal: options?.signal })
  return execHostCommand(conn, host, powerShellScriptFileCommand(scriptPath), options)
}
