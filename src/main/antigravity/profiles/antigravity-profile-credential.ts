import { isUtf8 } from 'node:buffer'
import { rm } from 'node:fs/promises'
import { visit } from 'jsonc-parser'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import { isDeepStrictEqual } from 'node:util'
import { basename, dirname, join } from 'node:path'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import {
  openPinnedSubdirectory,
  readBoundedUserFile
} from '../orca-home/antigravity-orca-home-config-sync'
import { parseAntigravityNativeCredential as parse } from '../credentials/native-credential-codec'
import * as slots from '../credentials/native-credential-slot'
import * as files from '../credentials/native-file-credentials'
import { publishPosixCredentialFile } from '../credentials/native-file-credential-publish'
import * as stage from '../credentials/native-file-credential-stage'
import { antigravityProfileAppDataDir, profileDirectoryIdentity } from './antigravity-profile-paths'

function conflict(): never {
  throw new Error('Antigravity login changed. Try signing in again.')
}

async function generation(path: string) {
  const file = await lstatIfPresent(path)
  if (!file) {
    return null
  }
  if (
    !file.isFile() ||
    file.nlink !== 1n ||
    file.size > stage.MAX_ANTIGRAVITY_CREDENTIAL_BYTES ||
    (process.getuid && Number(file.uid) !== process.getuid())
  ) {
    conflict()
  }
  const { dev, ino, ctimeNs, mtimeNs, size } = file
  return { dev, ino, ctimeNs, mtimeNs, size }
}

export async function profileCredential(dir: string) {
  const app = antigravityProfileAppDataDir(dir)
  const marker = join(app, slots.ANTIGRAVITY_UNIFIED_SESSION_FILE)
  const location = async () => ({
    profile: await profileDirectoryIdentity(dir),
    app: await profileDirectoryIdentity(app),
    marker: await generation(marker)
  })
  const original = await location()
  const unified = original.marker !== null
  const path = join(app, slots.antigravityTokenFileForSlot(unified ? 'unified' : 'legacy'))
  const version = await generation(path)
  if (!version) {
    throw new Error('Antigravity did not save a private login.')
  }
  const assertLocation = async () => {
    if (!isDeepStrictEqual(await location(), original)) {
      conflict()
    }
  }
  const assertCurrent = async () => {
    await assertLocation()
    if (!isDeepStrictEqual(await generation(path), version)) {
      conflict()
    }
  }
  const bytes = await readBoundedUserFile(path, version)
  await assertCurrent()
  if (!bytes || bytes.length > stage.MAX_ANTIGRAVITY_CREDENTIAL_BYTES) {
    conflict()
  }
  const login = parse(stage.decodeUtf8CredentialBytes(bytes))
  const seen = new Set<string>()
  visit(login.contents, {
    onObjectProperty(key) {
      const name = key.toLowerCase().replace(/\u017f/g, 's')
      if (/^(access_token|refresh_token|token)$/.test(name)) {
        if (seen.has(name) || key !== name) {
          conflict()
        }
        seen.add(name)
      }
    }
  })
  if (login.unified !== unified) {
    conflict()
  }
  return { login, dir, path, assertCurrent }
}

type Staged = Awaited<ReturnType<typeof profileCredential>>

export async function publishProfileCredential(staged: Staged) {
  const { dir, login, assertCurrent } = staged
  const pinned = await openPinnedSubdirectory(
    dirname(dir),
    [basename(dir), basename(dirname(staged.path))],
    {
      create: false,
      rejectLinks: true
    }
  )
  if (!pinned) {
    conflict()
  }
  try {
    const guard = async () => {
      await pinned.assertStillContained()
      await assertCurrent()
      return true
    }
    await writeCredentialFileAtomic(
      join(pinned.dirPath, basename(staged.path)),
      Buffer.from(login.contents),
      guard,
      true
    )
  } finally {
    await pinned.close()
  }
}

export async function replaceProfileCredential(
  staged: Staged,
  dir: string,
  save: () => Promise<void>
) {
  const pinned = await openPinnedSubdirectory(dirname(dir), [basename(dir)], {
    create: false,
    rejectLinks: true
  })
  if (!pinned) {
    conflict()
  }
  try {
    const app = antigravityProfileAppDataDir(pinned.dirPath)
    const original = await profileDirectoryIdentity(app)
    const marker = join(app, slots.ANTIGRAVITY_UNIFIED_SESSION_FILE)
    const flag = await generation(marker)
    const path = join(app, basename(staged.path))
    const { contents, unified } = staged.login
    const switchSlot = (next: boolean) =>
      next ? slots.writeUnifiedSessionFlag(marker) : slots.removeUnifiedSessionFlag(marker)
    const checkFolder = async () => {
      await pinned.assertStillContained()
      if ((await profileDirectoryIdentity(app)) !== original) {
        conflict()
      }
    }
    const checkSlot = async () => {
      await checkFolder()
      if (!isDeepStrictEqual(await generation(marker), flag)) {
        conflict()
      }
    }
    if (!(await generation(path))) {
      await files.createAntigravityFileCredentialBackend(path).read()
    }
    const version = await generation(path)
    const previous = version && (await readBoundedUserFile(path, version))
    await staged.assertCurrent()
    await checkSlot()
    const atomic = async (bytes: Buffer, expected: Awaited<ReturnType<typeof generation>>) => {
      await writeCredentialFileAtomic(
        path,
        bytes,
        async () => {
          await checkFolder()
          if (!isDeepStrictEqual(await generation(path), expected)) {
            conflict()
          }
          return true
        },
        true
      )
    }
    if (process.platform !== 'win32' && (!previous || isUtf8(previous))) {
      const expected = previous?.toString() || null
      await publishPosixCredentialFile(
        path,
        contents,
        expected,
        files.readAntigravityCredentialFile,
        parse,
        checkSlot
      ).catch((error: unknown) => {
        if (!(error instanceof Error && 'cleanupOnly' in error && error.cleanupOnly === true)) {
          throw error
        }
        console.warn('[antigravity] Could not clean up the previous credential.')
      })
    } else {
      await atomic(Buffer.from(contents), version)
    }
    await checkSlot()
    const published = await generation(path)
    if (!published || (await files.readAntigravityCredentialFile(path)) !== contents) {
      conflict()
    }
    const changed = unified !== Boolean(flag)
    if (changed) {
      await switchSlot(unified)
    }
    try {
      await save()
    } catch (error) {
      await checkFolder()
      if (
        isDeepStrictEqual(await generation(path), published) &&
        Boolean(await generation(marker)) === unified
      ) {
        if (changed) {
          await switchSlot(!unified)
        }
        await (previous ? atomic(previous, published) : rm(path))
      }
      throw error
    }
  } finally {
    await pinned.close()
  }
}
