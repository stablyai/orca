// Tests run the real Windows-drive checks as a WSL-host orcad sees them: the host marker, Linux,
// and a mountinfo naming `mountPoint` as drive C:. Pair with a node:fs/promises mock that answers
// /proc/self/mountinfo from `wslHostDriveMountInfo`.
import { ORCAD_WSL_HOST_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'

export const wslHostDriveMountInfo = { text: '' }

/** One drvfs mount line, as /proc/self/mountinfo spells it. */
export function drvfsMountInfoLine(mountPoint: string): string {
  return `36 25 0:31 / ${mountPoint} rw,noatime - drvfs C: rw,uid=1000\n`
}

/** Makes this process read as a WSL-host orcad with `mountPoint` on drive C:; returns the undo. */
export function simulateWslHostDrive(mountPoint: string): () => void {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  const previous = {
    host: process.env[ORCAD_WSL_HOST_ENV],
    distro: process.env.WSL_DISTRO_NAME
  }
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  process.env[ORCAD_WSL_HOST_ENV] = '1'
  process.env.WSL_DISTRO_NAME = 'Ubuntu'
  wslHostDriveMountInfo.text = drvfsMountInfoLine(mountPoint)
  return () => {
    if (platform) {
      Object.defineProperty(process, 'platform', platform)
    }
    restoreEnv(ORCAD_WSL_HOST_ENV, previous.host)
    restoreEnv('WSL_DISTRO_NAME', previous.distro)
    wslHostDriveMountInfo.text = ''
  }
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name]
  } else {
    process.env[name] = value
  }
}
