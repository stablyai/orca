import { constants } from 'node:fs'
import { open, rename, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { basename, dirname, join } from 'node:path'
import { LOCAL_READ_OPEN_FLAGS } from '../../filesystem/local-file-io/local-regular-file-read'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { openPinnedSubdirectory } from '../antigravity-orca-home-config-sync'
import { parseAntigravityNativeCredential as parse } from '../native-credential-codec'
import {
  ANTIGRAVITY_UNIFIED_SESSION_FILE,
  antigravityTokenFileForSlot
} from '../native-credential-slot'
import {
  createAntigravityFileCredentialBackend,
  readAntigravityCredentialFile
} from '../native-file-credentials'
import { publishPosixCredentialFile } from '../native-file-credential-publish'
import {
  decodeUtf8CredentialBytes,
  MAX_ANTIGRAVITY_CREDENTIAL_BYTES,
  readPrivateHandleBounded
} from '../native-file-credential-stage'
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
    (process.getuid && Number(file.uid) !== process.getuid())
  ) {
    conflict()
  }
  return [file.dev, file.ino, file.ctimeNs, file.size].join(':')
}

export async function profileCredential(dir: string) {
  const app = antigravityProfileAppDataDir(dir)
  const marker = join(app, ANTIGRAVITY_UNIFIED_SESSION_FILE)
  const location = async () => ({
    profile: await profileDirectoryIdentity(dir),
    app: await profileDirectoryIdentity(app),
    marker: await generation(marker)
  })
  const original = await location()
  const unified = original.marker !== null
  const path = join(app, antigravityTokenFileForSlot(unified ? 'unified' : 'legacy'))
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
    if ((await generation(path)) !== version) {
      conflict()
    }
  }
  const handle = await open(path, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
  try {
    const file = await handle.stat({ bigint: true })
    if (
      !file.isFile() ||
      file.nlink !== 1n ||
      (process.getuid && Number(file.uid) !== process.getuid()) ||
      file.size > MAX_ANTIGRAVITY_CREDENTIAL_BYTES ||
      [file.dev, file.ino, file.ctimeNs, file.size].join(':') !== version
    ) {
      conflict()
    }
    const contents = decodeUtf8CredentialBytes(
      await readPrivateHandleBounded(handle, Number(file.size))
    )
    await assertCurrent()
    const login = parse(contents)
    if (login.unified !== unified) {
      conflict()
    }
    return { login, dir, path, assertCurrent, assertLocation }
  } finally {
    await handle.close()
  }
}

export async function publishProfileCredential(
  staged: Awaited<ReturnType<typeof profileCredential>>,
  live?: Awaited<ReturnType<typeof profileCredential>>
) {
  const { contents } = staged.login
  await staged.assertCurrent()
  const destination = live ?? staged
  const { dir } = destination
  const pinned = await openPinnedSubdirectory(dirname(dir), [basename(dir)], { create: false })
  if (!pinned) {
    conflict()
  }
  try {
    await pinned.assertStillContained()
    await destination.assertCurrent()
    const path = join(antigravityProfileAppDataDir(pinned.dirPath), basename(destination.path))
    if (!live) {
      const temp = `${path}.verified`
      await writeFile(temp, contents, { flag: 'wx', mode: 0o600 })
      await staged.assertCurrent()
      await rename(temp, path)
      return
    }
    const expected = live.login.contents
    if (process.platform === 'win32') {
      await createAntigravityFileCredentialBackend(path).write(contents, expected)
      return
    }
    await publishPosixCredentialFile(
      path,
      contents,
      expected,
      readAntigravityCredentialFile,
      parse,
      live.assertLocation
    )
  } finally {
    await pinned.close()
  }
}
