import { isUtf8 } from 'node:buffer'
import { clearStagedSettings } from './antigravity-profile-setup'
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { antigravityEmailLoginMatches } from '../accounts/native-account-match'
import type { StoredAntigravityAccount } from '../accounts/native-account-store'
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
import { createProfileCredentialBackend } from '../credentials/native-credential-backend'
import * as files from '../credentials/native-file-credentials'
import { publishPosixCredentialFile } from '../credentials/native-file-credential-publish'
import * as stage from '../credentials/native-file-credential-stage'
import {
  antigravityProfileAppDataDir,
  profileDirectoryIdentity,
  antigravityProfileDir,
  requireAntigravityProfile,
  ANTIGRAVITY_PROFILES_DIR_NAME,
  ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME
} from './antigravity-profile-paths'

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
    await guard()
    await clearStagedSettings(pinned.dirPath)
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

export function matchesProfileOwner(
  row: StoredAntigravityAccount,
  saved: ReturnType<typeof parse>,
  live: ReturnType<typeof parse>
): boolean {
  if (row.authMethod !== live.authMethod) {
    return false
  }
  if (row.subject && live.identity) {
    return row.subject === live.identity.subject
  }
  if (!live.identity && !live.credentialEmail) {
    return !!live.refreshToken && live.refreshToken === saved.refreshToken
  }
  return antigravityEmailLoginMatches(row, live)
}

export async function syncProfileCredential(
  dir: string,
  row: StoredAntigravityAccount,
  importLogin: (hasFolderLogin: boolean) => Promise<ReturnType<typeof parse> | null>,
  selecting = false
) {
  return withProfileCredentialFile(dir, async (file, check) => {
    const live = await file.read()
    if (!selecting && live?.contents === row.credentials) {
      return null
    }
    const saved = parse(row.credentials)
    if (live && live.contents !== row.credentials && !matchesProfileOwner(row, saved, live)) {
      if (!selecting || !row.profileOwnerMismatch) {
        return 'mismatch'
      }
      await check()
      await file.write(saved.contents, live.contents)
      return saved
    }
    const imported = !live || selecting ? await importLogin(!!live) : null
    const newer =
      imported?.refreshToken &&
      imported.accessTokenExpiresAt &&
      (!live ||
        (live.accessTokenExpiresAt && imported.accessTokenExpiresAt > live.accessTokenExpiresAt))
    const other = newer ? imported : live
    const expiry = saved.accessTokenExpiresAt
    const nextExpiry = other?.refreshToken && other.accessTokenExpiresAt
    if (live) {
      if (!expiry || !nextExpiry || (expiry === nextExpiry && other === live)) {
        return null
      }
      if (expiry > nextExpiry && !saved.refreshToken) {
        return null
      }
    }
    const next = other && expiry && nextExpiry && nextExpiry > expiry ? other : saved
    await check()
    if (next !== live) {
      await file.write(next.contents, live?.contents ?? null)
    }
    return next
  })
}

export async function withProfileCredentialFile<T>(
  dir: string,
  operation: (
    file: ReturnType<typeof createProfileCredentialBackend>,
    check: () => Promise<void>
  ) => Promise<T>
) {
  const pinned = await openPinnedSubdirectory(dirname(dir), [basename(dir)], {
    create: false,
    rejectLinks: true
  })
  if (!pinned) {
    conflict()
  }
  try {
    const file = createProfileCredentialBackend(antigravityProfileAppDataDir(pinned.dirPath))
    return await operation(file, () => pinned.assertStillContained())
  } finally {
    await pinned.close()
  }
}

export async function removeProfileCredentials(userData: string, id: string) {
  const dir = antigravityProfileDir(userData, id)
  if (!(await lstatIfPresent(dir))) {
    return
  }
  await requireAntigravityProfile(userData, id, homedir())
  const pinned = await openPinnedSubdirectory(
    userData,
    [ANTIGRAVITY_PROFILES_DIR_NAME, id, ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME],
    { create: false, rejectLinks: true }
  )
  if (!pinned) {
    return
  }
  try {
    const recovery = stage.antigravityCredentialStageDir(
      join(pinned.dirPath, slots.ANTIGRAVITY_LEGACY_TOKEN_FILE)
    )
    await pinned.assertStillContained()
    await rm(recovery, { recursive: true, force: true })
    for (const name of await slots.agyLoginArtifactNames(pinned.dirPath)) {
      await pinned.assertStillContained()
      await rm(join(pinned.dirPath, name), { force: true })
    }
  } finally {
    await pinned.close()
  }
}
