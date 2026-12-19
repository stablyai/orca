import { lstat, mkdir, readlink, rename, symlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { getSystemCodexHomePath } from '../../../codex/configuration/homes/codex-home-paths'

const HISTORY_FOLDERS = ['sessions', 'archived_sessions'] as const

/**
 * A gateway Codex home keeps its history in this host's Codex store, as account homes do: a move
 * packs a transcript only from the store and restores it there, where the resumed Codex finds it.
 * A folder of its own from an older build is set aside (never deleted) before the link is made.
 */
export async function linkGatewayCodexHistory(home: string): Promise<void> {
  const store = getSystemCodexHomePath()
  for (const name of HISTORY_FOLDERS) {
    try {
      await linkOne(join(home, name), join(store, name))
    } catch (error) {
      console.warn('[worker-accounts] gateway Codex history stays private', name, error)
    }
  }
}

async function linkOne(link: string, target: string): Promise<void> {
  await mkdir(target, { recursive: true, mode: 0o700 })
  const info = await lstat(link).catch(() => null)
  if (info?.isSymbolicLink() && resolve(await readlink(link)) === resolve(target)) {
    return
  }
  if (info) {
    await rename(link, `${link}.orca-unlinked-${Date.now()}`)
  }
  await symlink(target, link, 'junction').catch((error: NodeJS.ErrnoException) => {
    // Another launch linked it first.
    if (error.code !== 'EEXIST') {
      throw error
    }
  })
}
