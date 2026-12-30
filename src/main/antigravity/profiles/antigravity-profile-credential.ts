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

export async function profileCredential(dir: string, recover = false) {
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
  if (recover && process.platform !== 'win32') {
    await files.createAntigravityFileCredentialBackend(path).read()
  }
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
  return { login, dir, path, assertCurrent, assertLocation }
}

export async function publishProfileCredential(
  staged: Awaited<ReturnType<typeof profileCredential>>,
  live?: Awaited<ReturnType<typeof profileCredential>>
) {
  const { contents } = staged.login
  await staged.assertCurrent()
  const destination = live ?? staged
  const { dir } = destination
  const segments = [basename(dir)]
  if (!live) {
    segments.push(basename(antigravityProfileAppDataDir(dir)))
  }
  const pinned = await openPinnedSubdirectory(dirname(dir), segments, {
    create: false,
    rejectLinks: true
  })
  if (!pinned) {
    conflict()
  }
  try {
    await pinned.assertStillContained()
    await destination.assertCurrent()
    const app = live ? antigravityProfileAppDataDir(pinned.dirPath) : pinned.dirPath
    const path = join(app, basename(destination.path))
    if (!live || process.platform === 'win32') {
      const guard = async () => {
        if (live && (await files.readAntigravityCredentialFile(path)) !== live.login.contents) {
          conflict()
        }
        await destination.assertCurrent()
        return true
      }
      await writeCredentialFileAtomic(path, Buffer.from(contents), guard, true)
      return
    }
    await publishPosixCredentialFile(
      path,
      contents,
      live.login.contents,
      files.readAntigravityCredentialFile,
      parse,
      live.assertLocation
    ).catch((error: unknown) => {
      if (!(error instanceof Error && 'cleanupOnly' in error && error.cleanupOnly === true)) {
        throw error
      }
      console.warn('[antigravity] Could not clean up the previous credential.')
    })
  } finally {
    await pinned.close()
  }
}

function matchesProfileOwner(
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
  firstUse: () => Promise<ReturnType<typeof parse> | null>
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
    const live = await file.read()
    if (live?.contents === row.credentials) {
      return null
    }
    const saved = parse(row.credentials)
    if (live && !matchesProfileOwner(row, saved, live)) {
      return 'mismatch'
    }
    const other = live ?? (await firstUse())
    const expiry = saved.accessTokenExpiresAt
    const nextExpiry = other?.refreshToken && other.accessTokenExpiresAt
    if (live) {
      if (!expiry || !nextExpiry || expiry === nextExpiry) {
        return null
      }
      if (expiry > nextExpiry && !saved.refreshToken) {
        return null
      }
    }
    const next = other && expiry && nextExpiry && nextExpiry > expiry ? other : saved
    await pinned.assertStillContained()
    if (next !== live) {
      await file.write(next.contents, live?.contents ?? null)
    }
    return next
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
