import { app, utilityProcess } from 'electron'
import { HostedCommandClient } from '../git/command-runner/process-capture/hosted-command-client'
import { HOSTED_COMMAND_ENTRY } from '../git/command-runner/process-capture/hosted-command-protocol'
import { setHostedGitReadClient } from '../git/command-runner/process-capture/hosted-git-read'
import { resolveProviderExecPath } from '../provider-process/provider-exec-path'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'

export function installElectronHostedGitReads(): void {
  // Windows and WSL use the existing process worker and termination fences.
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    return
  }
  const client = new HostedCommandClient(() =>
    utilityProcess.fork(
      resolveWorkerThreadEntryPath(
        currentWorkerEntryLayout(__dirname),
        `${HOSTED_COMMAND_ENTRY}.js`
      ),
      [resolveProviderExecPath()],
      { serviceName: 'Orca Git Read Host', stdio: ['ignore', 'ignore', 'inherit'] }
    )
  )
  app.once('will-quit', () => client.close())
  setHostedGitReadClient(client)
}
