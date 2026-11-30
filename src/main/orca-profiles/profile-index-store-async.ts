import { access, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type {
  OrcaProfileIndex,
  OrcaProfileListState
} from '../../shared/orca-profiles/orca-profiles'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import {
  getOrcaProfileDirectory,
  getOrcaProfileIndexPath,
  getProfileUserDataPath
} from './profile-storage-paths'
import { createInitialProfileIndex, normalizeProfileIndex } from './profile-index-store'

async function readProfileIndexFileAsync(indexPath: string): Promise<OrcaProfileIndex | null> {
  try {
    return normalizeProfileIndex(JSON.parse(await readFile(indexPath, 'utf-8')))
  } catch {
    return null
  }
}

export async function getOrcaProfileListStateAsync(
  userDataPath = getProfileUserDataPath()
): Promise<OrcaProfileListState> {
  const indexPath = getOrcaProfileIndexPath(userDataPath)
  const index =
    (await readProfileIndexFileAsync(indexPath)) ??
    (await readProfileIndexFileAsync(`${indexPath}.bak`))
  if (index) {
    return {
      activeProfileId: index.activeProfileId,
      profiles: index.profiles
    }
  }
  const [hasPrimary, hasBackup] = await Promise.all([
    access(indexPath).then(
      () => true,
      () => false
    ),
    access(`${indexPath}.bak`).then(
      () => true,
      () => false
    )
  ])
  if (hasPrimary || hasBackup) {
    throw new Error(`Could not read active profile index ${indexPath}`)
  }
  const initial = createInitialProfileIndex()
  await mkdir(dirname(indexPath), { recursive: true })
  await mkdir(getOrcaProfileDirectory(initial.activeProfileId, userDataPath), { recursive: true })
  await writeFileDurable(
    durableWriteTempPath(indexPath),
    indexPath,
    JSON.stringify(initial, null, 2)
  )
  return {
    activeProfileId: initial.activeProfileId,
    profiles: initial.profiles
  }
}
