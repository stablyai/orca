import { createHash } from 'node:crypto'
import { runSkillCandidateTasks } from '../filesystem/skill-candidate-concurrency'
import {
  checkSkillPackageShape,
  observeSkillPackage
} from '../package-archive/skill-package-identity'

/** Reads of one synced skill folder; undefined when it is unreadable or too large to compare. */
export type ClaudeSyncedSkillFolder = {
  key: string
  readSizes: () => Promise<string | undefined>
  readContents: () => Promise<string | undefined>
}

/** Kept with its root scan, so each read happens at most once per scan. */
export function claudeSyncedSkillFolder(
  key: string,
  directoryPath: string
): ClaudeSyncedSkillFolder {
  return {
    key,
    readSizes: readOnce(async () =>
      (await checkSkillPackageShape(directoryPath)).map(({ path, size }) => [path, size])
    ),
    readContents: readOnce(async () =>
      (await observeSkillPackage(directoryPath)).files.map((file) => [file.path, file.exactSha256])
    )
  }
}

function readOnce(read: () => Promise<unknown[]>): () => Promise<string | undefined> {
  let digest: Promise<string | undefined> | undefined
  return () =>
    (digest ??= read().then(
      (files) => createHash('sha256').update(JSON.stringify(files)).digest('hex'),
      () => undefined
    ))
}

/** Keys of the folders that hold the same files as another one; every other folder is left out. */
export async function identicalSyncedFolderKeys(
  folders: ReadonlyMap<string, ClaudeSyncedSkillFolder>
): Promise<Map<string, string>> {
  let shared = sharedKeys([...folders].map(([path, { key }]) => ({ path, key })))
  for (const read of ['readSizes', 'readContents'] as const) {
    const refined = await runSkillCandidateTasks(
      shared.map(({ path, key }) => async () => {
        const digest = await folders.get(path)?.[read]()
        return digest === undefined ? null : { path, key: `${key}\0${digest}` }
      })
    )
    shared = sharedKeys(refined.filter((entry) => entry !== null))
  }
  return new Map(shared.map(({ path, key }) => [path, key]))
}

function sharedKeys(entries: { path: string; key: string }[]): { path: string; key: string }[] {
  const counts = new Map<string, number>()
  for (const { key } of entries) {
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return entries.filter(({ key }) => (counts.get(key) ?? 0) > 1)
}
