import { isProcessAlive } from '#shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { refreshSystemSshTrust, type SystemSshBuildArgsOptions } from '../system-ssh-args'
import { reserveLocalForwardPort } from './system-ssh-forward-port-reservation'
import {
  askControlMaster,
  type ControlMasterSocket,
  findControlMasterSocket,
  formatOpenSshForwardHost
} from './system-ssh-muxed-forward-cancel'

export type LiveControlMaster = ControlMasterSocket & { pid: number }

type MuxedLocalForward = {
  localPort: number
  /** The master holds the listener, so it is gone once that process is. */
  isUp: () => boolean
  close: () => Promise<void>
}

/** The running master this target's commands go through. */
export async function findLiveControlMaster(
  target: SshTarget,
  options?: SystemSshBuildArgsOptions
): Promise<LiveControlMaster | null> {
  // A silent login may have failed after verifying a replacement host. Its
  // forward must not fall back to a master authenticated with the former pin.
  const login = await refreshSystemSshTrust(options)
  if (login?.currentKnownHosts?.pinsChanged) {
    return null
  }
  const socket = await findControlMasterSocket(target, login)
  const pid = socket && (await readMasterPid(socket))
  return socket && pid ? { ...socket, pid } : null
}

async function readMasterPid(socket: ControlMasterSocket): Promise<number | null> {
  const check = await askControlMaster(socket, 'check')
  return Number(/\(pid=(\d+)\)/.exec(check?.stderr ?? '')?.[1]) || null
}

/** Adds one forward to a master; null when it refuses. */
export async function startMuxedLocalForward(
  master: LiveControlMaster,
  localPort: number,
  remoteHost: string,
  remotePort: number
): Promise<MuxedLocalForward | null> {
  const boundPort = await reserveLocalForwardPort(localPort)
  const forward = [
    '-L',
    `127.0.0.1:${boundPort}:${formatOpenSshForwardHost(remoteHost)}:${remotePort}`
  ]
  const added = await askControlMaster(master, 'forward', forward)
  // A reconnect can put another master on this socket at any time; `pid` must be the one that added it.
  if (!added || (await readMasterPid(master)) !== master.pid) {
    // Without an answer the master may still have added it.
    await askControlMaster(master, 'cancel', forward)
    return null
  }
  const isUp = (): boolean => isProcessAlive(master.pid)
  return {
    localPort: boundPort,
    isUp,
    close: async () => {
      if (isUp() && !(await askControlMaster(master, 'cancel', forward)) && isUp()) {
        console.warn(`[ssh] The ControlMaster kept its forward on 127.0.0.1:${boundPort}`)
      }
    }
  }
}
