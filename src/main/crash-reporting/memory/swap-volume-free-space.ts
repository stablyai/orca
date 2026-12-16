import { readVolumeFreeSpaceBytes, systemVolumeRoot } from '../../filesystem/system-volume-space'

// Volume space is context only: Windows pagefile location and growth limits are unknown here.
// Linux is excluded because free filesystem space cannot expand fixed swap or zram.

const BYTES_PER_MB = 1024 * 1024

export type SwapVolumeFreeSpace = {
  freeMB: number
  /** Measured volume label, with trailing separators removed for redaction. */
  volume: string
}

type SwapVolumeFreeSpaceReader = (
  platform: NodeJS.Platform
) => Promise<SwapVolumeFreeSpace | undefined>

function swapVolumeAnchor(platform: NodeJS.Platform): string | undefined {
  return platform === 'darwin' || platform === 'win32'
    ? (systemVolumeRoot(platform) ?? undefined)
    : undefined
}

function volumeLabel(root: string): string {
  const trimmed = root.replace(/[\\/]+$/, '')
  return trimmed.length > 0 ? trimmed : root
}

async function statfsSwapVolumeFreeSpace(
  platform: NodeJS.Platform
): Promise<SwapVolumeFreeSpace | undefined> {
  const root = swapVolumeAnchor(platform)
  if (!root) {
    return undefined
  }
  const bytes = await readVolumeFreeSpaceBytes(root)
  return bytes === null
    ? undefined
    : { freeMB: Math.round(bytes / BYTES_PER_MB), volume: volumeLabel(root) }
}

let swapVolumeFreeSpaceReader: SwapVolumeFreeSpaceReader = statfsSwapVolumeFreeSpace

export function readSwapVolumeFreeSpace(
  platform: NodeJS.Platform = process.platform
): Promise<SwapVolumeFreeSpace | undefined> {
  return swapVolumeFreeSpaceReader(platform)
}
