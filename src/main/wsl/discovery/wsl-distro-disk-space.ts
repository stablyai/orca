import { statfs } from 'node:fs/promises'
import { readWslDistroBasePath, readWslDistroRegistryIdShared } from './wsl-distro-registry-id'

/** Free space on the Windows drive that holds the distro's virtual disk, which grows on use and never shrinks by itself. */
export async function readWslDistroDriveFreeKb(distro: string): Promise<number | null> {
  try {
    const id = await readWslDistroRegistryIdShared(distro)
    const basePath = id && (await readWslDistroBasePath(id))
    if (!basePath) {
      return null
    }
    const { bavail, bsize } = await statfs(basePath.replace(/^\\\\\?\\(?=[a-z]:)/iu, ''))
    return (bavail * bsize) / 1024
  } catch {
    return null
  }
}
