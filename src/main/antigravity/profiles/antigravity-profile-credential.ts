import { visit } from 'jsonc-parser'
import { writeCredentialFileAtomic } from '../../credentials/integration-credential-file'
import { isDeepStrictEqual } from 'node:util'
import { basename, dirname, join } from 'node:path'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { openPinnedSubdirectory, readBoundedUserFile } from '../antigravity-orca-home-config-sync'
import { parseAntigravityNativeCredential as parse } from '../native-credential-codec'
import * as slots from '../native-credential-slot'
import * as files from '../native-file-credentials'
import { publishPosixCredentialFile } from '../native-file-credential-publish'
import * as stage from '../native-file-credential-stage'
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

export function profileCredential(dir: string) {
  return readProfileCredential(dir, false).then((entry) => {
    if (!entry.login) {
      throw new Error('Antigravity did not save a private login.')
    }
    return { ...entry, login: entry.login }
  })
}
export async function readProfileCredential(dir: string, recover: boolean) {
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
  if (!version) {
    return { login: null, dir, path, unified, assertCurrent, assertLocation }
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
  return { login, dir, path, unified, assertCurrent, assertLocation }
}

export async function publishProfileCredential(
  staged: Awaited<ReturnType<typeof profileCredential>>,
  live?: Awaited<ReturnType<typeof readProfileCredential>>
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
    if (!live?.login || process.platform === 'win32') {
      const guard = async () => {
        if (
          live &&
          (await files.readAntigravityCredentialFile(path)) !== (live.login?.contents ?? null)
        ) {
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
