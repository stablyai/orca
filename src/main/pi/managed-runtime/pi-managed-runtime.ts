// Orca's own Pi pins a reviewed Pi release with hardcoded per-platform SHA-256 checksums.

import { join } from 'node:path'
import type { ManagedAgentCli, ManagedRuntimePin } from '../../node-runtime/managed-runtime-release'
import { requireRuntimeAnswersVersion } from '../../node-runtime/managed-runtime-version-check'
import { isMuslHost } from '../../node-runtime/linux-libc-probe'
import { parseCliVersion } from '../../../shared/app-lifecycle/identity/app-version'

const LABEL = 'Pi'
const PI_PINNED_VERSION = '1.8.0'
const PI_RELEASE_BASE = `https://github.com/earendil-works/pi/releases/download/v${PI_PINNED_VERSION}`

type PinnedPiAsset = {
  asset: string
  format: 'tar.gz' | 'zip'
  sha256: string
  bytes: number
}

const PI_PINNED_ASSETS: Record<string, PinnedPiAsset> = {
  'darwin-arm64': {
    asset: 'pi-darwin-arm64.tar.gz',
    format: 'tar.gz',
    sha256: 'd5e34f47eea56ec0aad6ef1a3bebb7256dc33392cae5b642f51a35a8443604c4',
    bytes: 48_179_247
  },
  'darwin-x64': {
    asset: 'pi-darwin-x64.tar.gz',
    format: 'tar.gz',
    sha256: '54f3bfabcac202c0787aa80e5948798e4d35afeed8e492dab8e11e1cad21eccb',
    bytes: 50_688_734
  },
  'linux-arm64': {
    asset: 'pi-linux-arm64.tar.gz',
    format: 'tar.gz',
    sha256: '028f26cc2d025091b994193660d5dc08ad50a71b4ec14928661ae3c9ab6e2f9e',
    bytes: 58_892_743
  },
  'linux-x64': {
    asset: 'pi-linux-x64.tar.gz',
    format: 'tar.gz',
    sha256: 'acb943e33e71fe6f4db786f869724d3f43fa20dccac5d6b6b7e0d7461831a2f0',
    bytes: 59_026_468
  },
  'windows-arm64': {
    asset: 'pi-windows-arm64.zip',
    format: 'zip',
    sha256: 'd7360bf2c005df7c263385b7de5673f3cdc0cf3ec82aa4f19715f3ab8631f44c',
    bytes: 56_721_719
  },
  'windows-x64': {
    asset: 'pi-windows-x64.zip',
    format: 'zip',
    sha256: '0281e77aa0f6f0c7d7dbdc06dd1506595641fc33668bade8ab5e319d686ed879',
    bytes: 62_045_181
  }
}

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

export function piManagedPin(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): ManagedRuntimePin | null {
  const target = piManagedTarget(platform, arch)
  const spec = target ? PI_PINNED_ASSETS[target] : undefined
  if (!spec) {
    return null
  }
  return {
    version: PI_PINNED_VERSION,
    url: `${PI_RELEASE_BASE}/${spec.asset}`,
    archiveSha256: spec.sha256,
    archiveBytes: spec.bytes,
    format: spec.format,
    executables: [piManagedCommand(platform)]
  }
}

const executable = (folder: string): string => join(folder, ...piManagedCommand().split('/'))

export const PI_MANAGED_CLI: ManagedAgentCli = {
  runtime: {
    label: LABEL,
    root: (dataDirectory) => join(dataDirectory, 'agent-runtimes', 'pi'),
    pin: () => piManagedPin(),
    updatesToPin: true,
    validate: (folder, pin, signal) =>
      requireRuntimeAnswersVersion(
        executable(folder),
        LABEL,
        pin.version,
        (answered) => parseCliVersion(answered) === pin.version,
        signal
      )
  },
  available: () => piManagedPin() !== null,
  executable
}
