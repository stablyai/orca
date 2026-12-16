import { lstat, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { lock } from '../../../shared/filesystem/file-lock'
import { ownedByOrca, OWNER_MARKER } from './native-chat-temporary-folder'
import {
  durableTemporaryArchiveFile,
  temporaryArchiveDirectory
} from './native-chat-temporary-archive-files'
import {
  temporaryArchiveGit,
  TEMPORARY_CHECKOUT_ARCHIVE_NAME,
  temporaryCheckoutArchiveRoot,
  type TemporaryStorageGit
} from './native-chat-temporary-archive-git'

export type TemporaryCheckoutArchive = {
  directory: string
  publishedRepositories: readonly string[]
  git: TemporaryStorageGit
  assertLocked: () => void
  release: () => Promise<void>
}

export async function openTemporaryCheckoutArchive(
  stateDirectory: string,
  key: string,
  runGit?: TemporaryStorageGit,
  publishedRepositories: readonly string[] = []
): Promise<TemporaryCheckoutArchive> {
  if (!/^[0-9a-f]{32}$/.test(key)) {
    throw new Error('Invalid archive namespace')
  }
  const root = temporaryCheckoutArchiveRoot(stateDirectory)
  const parent = join(root, key)
  for (const folder of [join(stateDirectory, 'state'), root, parent]) {
    await temporaryArchiveDirectory(folder)
  }
  const directory = join(parent, TEMPORARY_CHECKOUT_ARCHIVE_NAME)
  if (!(await lstat(directory).catch(() => null))) {
    await mkdir(directory, { mode: 0o700 })
    await durableTemporaryArchiveFile(join(directory, OWNER_MARKER), key)
  }
  await temporaryArchiveDirectory(directory)
  if (!(await ownedByOrca(directory, key))) {
    throw new Error('Archive ownership cannot be verified')
  }
  let compromised: Error | undefined
  const release = await lock(join(directory, 'transaction'), {
    realpath: false,
    retries: 0,
    onCompromised: (error) => {
      compromised = error
    }
  })
  const assertLocked = () => {
    if (compromised) {
      throw compromised
    }
  }
  try {
    const git = temporaryArchiveGit(runGit)
    for (const folder of [join(directory, 'bundles'), join(directory, 'records')]) {
      await temporaryArchiveDirectory(folder)
    }
    return {
      directory,
      publishedRepositories,
      git,
      assertLocked,
      release: async () => {
        if (!compromised) {
          await release()
        }
      }
    }
  } catch (error) {
    if (!compromised) {
      await release()
    }
    throw error
  }
}

export { archiveCompactTemporaryCheckout as archiveTemporaryCheckout } from './native-chat-temporary-compact-archive'
