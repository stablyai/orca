import { lstat, readlink, symlink, unlink } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { toNamespacedPath } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'

export type DirectoryLinkStage = { path: string; publish: () => Promise<void> }

async function removeOwnedLink(path: string, target: string, identity?: BigIntStats) {
  try {
    const current = await lstat(path, { bigint: true })
    if (
      current.isSymbolicLink() &&
      (!identity || (identity.dev === current.dev && identity.ino === current.ino)) &&
      toNamespacedPath(await readlink(path)) === toNamespacedPath(target)
    ) {
      await unlink(path)
    }
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
}

export function directoryLinkPublication(
  source: string,
  destination: string,
  platform: NodeJS.Platform
) {
  let created = false
  let identity: BigIntStats | undefined
  const kind = platform === 'win32' ? 'junction' : 'dir'
  return {
    async publish(stage?: DirectoryLinkStage) {
      let staged: BigIntStats | undefined
      if (stage?.path) {
        await symlink(destination, stage.path, kind)
      }
      try {
        if (stage?.path) {
          staged = await lstat(stage.path, { bigint: true })
          if (
            !staged.isSymbolicLink() ||
            toNamespacedPath(await readlink(stage.path)) !== toNamespacedPath(destination)
          ) {
            throw new Error('Staged directory link was replaced')
          }
        }
        await (stage ? stage.publish() : symlink(destination, source, kind))
        created = true
        identity = await lstat(source, { bigint: true })
        if (
          !identity.isSymbolicLink() ||
          toNamespacedPath(await readlink(source)) !== toNamespacedPath(destination) ||
          (staged && (identity.dev !== staged.dev || identity.ino !== staged.ino))
        ) {
          throw new Error('Published directory link was replaced')
        }
      } finally {
        if (stage?.path) {
          await removeOwnedLink(stage.path, destination, staged)
        }
      }
    },
    async retract() {
      if (created) {
        await removeOwnedLink(source, destination, identity)
      }
    }
  }
}
