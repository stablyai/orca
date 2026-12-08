// Orca's own Pi follows Pi's latest GitHub release, hashed by its published SHA256SUMS.

import { join } from 'node:path'
import type { ManagedAgentCli, ManagedRuntimePin } from '../../node-runtime/managed-runtime-release'
import { followLatestRelease } from '../../node-runtime/managed-runtime-latest-release'
import { githubLatestReleaseAsset } from '../../node-runtime/github-latest-release'
import { requireRuntimeAnswersVersion } from '../../node-runtime/managed-runtime-version-check'
import { isMuslHost } from '../../node-runtime/linux-libc-probe'
import { parseCliVersion } from '../../../shared/app-lifecycle/identity/app-version'

const LABEL = 'Pi'

/** The release's name for this host's build, e.g. `darwin-arm64` or `windows-x64`. */
export function piManagedTarget(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string | null {
  const cpu = arch === 'arm64' || arch === 'x64' ? arch : null
  const os =
    platform === 'darwin'
      ? 'darwin'
      : platform === 'win32'
        ? 'windows'
        : platform === 'linux' && !isMuslHost()
          ? 'linux'
          : null
  return cpu && os ? `${os}-${cpu}` : null
}

export const piManagedCommand = (platform: NodeJS.Platform = process.platform): string =>
  platform === 'win32' ? 'pi/pi.exe' : 'pi/pi'

async function fetchLatestPin(signal?: AbortSignal): Promise<ManagedRuntimePin | null> {
  const target = piManagedTarget()
  const format = process.platform === 'win32' ? 'zip' : 'tar.gz'
  const release = target
    ? await githubLatestReleaseAsset({
        label: LABEL,
        repo: 'badlogic/pi-mono',
        version: (tag) => tag.match(/^v(\d+\.\d+\.\d+)$/)?.[1] ?? null,
        asset: `pi-${target}.${format}`,
        checksums: 'SHA256SUMS',
        signal
      })
    : null
  return (
    release && {
      version: release.version,
      url: release.url,
      archiveSha256: release.sha256,
      archiveBytes: release.bytes,
      format,
      executables: [piManagedCommand()]
    }
  )
}

const executable = (folder: string): string => join(folder, ...piManagedCommand().split('/'))

export const PI_MANAGED_CLI: ManagedAgentCli = {
  runtime: {
    label: LABEL,
    root: (dataDirectory) => join(dataDirectory, 'agent-runtimes', 'pi'),
    ...followLatestRelease(fetchLatestPin),
    validate: (folder, pin, signal) =>
      requireRuntimeAnswersVersion(
        executable(folder),
        LABEL,
        pin.version,
        (answered) => parseCliVersion(answered) === pin.version,
        signal
      )
  },
  available: () => piManagedTarget() !== null,
  executable
}
