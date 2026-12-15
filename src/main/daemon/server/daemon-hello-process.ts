import { readHelperReadyRssMb } from '../../runtime/helper-ready-rss'
import { canReleaseHostProcessKillOnCloseJob } from '../../windows/windows-pty-job'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'

// launchd uses the first authenticated hello instead of a fork IPC readiness message.
let sampleOnHello = process.platform === 'darwin' && !process.send
let readyRssMb: number | undefined

export function daemonHelloProcess(): Pick<
  DaemonEndpointIdentity,
  'pid' | 'readyRssMb' | 'windowsReleasableHostJob'
> {
  if (sampleOnHello) {
    sampleOnHello = false
    readyRssMb = readHelperReadyRssMb()
  }
  return {
    pid: process.pid,
    readyRssMb,
    windowsReleasableHostJob: canReleaseHostProcessKillOnCloseJob() || undefined
  }
}
