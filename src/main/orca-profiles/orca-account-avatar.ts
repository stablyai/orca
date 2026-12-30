import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readPngDimensions } from '#shared/file-preview/raster-image-dimensions'
import { ACCOUNT_AVATAR_SIZE, accountAvatarKey } from '#shared/orca-profiles/account-avatar'
import type { OrcaAccountAvatarSnapshot } from '#shared/orca-profiles/orca-profiles'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { decodePngRgba } from '../browser/cdp/commands/cdp-png-codec'

export type OrcaAccountAvatarSession = {
  userId: string
  signInOrigin?: string
  profileId: string
  generation: number
}

const MAX_BYTES = 128 * 1024
const PREFIX = 'data:image/png;base64,'

// Only this account's queue can be staging a picture with this prefix.
async function clearStagedPictures(directory: string, name: string): Promise<void> {
  const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return []
    }
    throw error
  })
  const prefix = `${name}.png.`
  for (const file of files) {
    if (file.startsWith(prefix) && /^[0-9a-f-]{36}\.tmp$/.test(file.slice(prefix.length))) {
      await rm(join(directory, file), { force: true })
    }
  }
}

function validThumbnail(bytes: Buffer): boolean {
  const size = readPngDimensions(bytes)
  return (
    bytes.length <= MAX_BYTES &&
    size?.width === ACCOUNT_AVATAR_SIZE &&
    size.height === ACCOUNT_AVATAR_SIZE
  )
}

// Keep the session check and rename dispatch in one turn, including after a Windows lock.
async function publishAvatar(
  temp: string,
  path: string,
  isCurrent: () => boolean
): Promise<boolean> {
  for (let attempt = 1; isCurrent(); attempt++) {
    try {
      await rename(temp, path)
      return true
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      if (
        process.platform !== 'win32' ||
        attempt >= 6 ||
        (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')
      ) {
        throw error
      }
      await delay(attempt * 50)
    }
  }
  return false
}

async function readThumbnail(path: string): Promise<string | null> {
  try {
    const stat = await lstat(path)
    if (!stat.isFile() || stat.size > MAX_BYTES) {
      return null
    }
    const bytes = await readFile(path)
    return validThumbnail(bytes) ? `${PREFIX}${bytes.toString('base64')}` : null
  } catch {
    return null
  }
}

export class OrcaAccountAvatarStore {
  private readonly queues = new Map<string, Promise<void>>()
  private readonly revisions = new Map<string, number>()
  private pending: { version: string; id: string } | null = null

  constructor(
    private readonly session: () => OrcaAccountAvatarSession | null,
    private readonly userDataPath: () => string
  ) {}

  private current() {
    const session = this.session()
    if (!session) {
      return null
    }
    const { profileId, signInOrigin, userId, generation } = session
    const key = accountAvatarKey(profileId, signInOrigin, userId)
    const name = createHash('sha256')
      .update(JSON.stringify([signInOrigin, userId]))
      .digest('hex')
    const version = JSON.stringify([key, generation, this.revisions.get(name) ?? 0])
    const directory = join(this.userDataPath(), 'account-avatars')
    return { key, version, name, directory, path: join(directory, `${name}.png`) }
  }

  async read(): Promise<OrcaAccountAvatarSnapshot | null> {
    const current = this.current()
    if (!current) {
      return null
    }
    return runKeyedSerializedOperation(this.queues, current.name, async () => {
      if (!this.revisions.has(current.name)) {
        try {
          await clearStagedPictures(current.directory, current.name)
          this.revisions.set(current.name, 0)
        } catch {
          // Still show the saved picture. Reset retries cleanup before removing it.
        }
      }
      const src = await readThumbnail(current.path)
      const latest = this.current()
      return latest?.key === current.key ? { key: latest.key, version: latest.version, src } : null
    })
  }

  async begin(version: string): Promise<string | null> {
    const current = this.current()
    if (!current || current.version !== version) {
      return null
    }
    return runKeyedSerializedOperation(this.queues, current.name, async () => {
      if (this.current()?.version !== version) {
        return null
      }
      this.pending = { version, id: randomUUID() }
      return this.pending.id
    })
  }

  async save(id: string, src: string): Promise<boolean> {
    const current = this.current()
    if (
      !current ||
      !this.pending ||
      this.pending.id !== id ||
      this.pending.version !== current.version
    ) {
      return false
    }
    if (
      typeof src !== 'string' ||
      src.length > PREFIX.length + Math.ceil(MAX_BYTES / 3) * 4 ||
      !src.startsWith(PREFIX)
    ) {
      return false
    }
    const bytes = Buffer.from(src.slice(PREFIX.length), 'base64')
    if (!validThumbnail(bytes)) {
      return false
    }
    try {
      const { width, height } = decodePngRgba(bytes)
      if (width !== ACCOUNT_AVATAR_SIZE || height !== ACCOUNT_AVATAR_SIZE) {
        return false
      }
    } catch {
      return false
    }
    return runKeyedSerializedOperation(this.queues, current.name, async () => {
      if (this.pending?.id !== id || this.current()?.version !== current.version) {
        return false
      }
      this.pending = null
      await mkdir(current.directory, { recursive: true, mode: 0o700 })
      const temp = `${current.path}.${randomUUID()}.tmp`
      let published = false
      try {
        await writeFile(temp, bytes, { mode: 0o600, flag: 'wx' })
        published = await publishAvatar(
          temp,
          current.path,
          () => this.current()?.version === current.version
        )
        if (published) {
          this.revisions.set(current.name, (this.revisions.get(current.name) ?? 0) + 1)
        }
        return published
      } finally {
        if (!published) {
          await rm(temp, { force: true })
        }
      }
    })
  }

  async reset(version: string): Promise<boolean> {
    const current = this.current()
    if (!current || current.version !== version) {
      return false
    }
    return runKeyedSerializedOperation(this.queues, current.name, async () => {
      if (this.current()?.version !== version) {
        return false
      }
      await clearStagedPictures(current.directory, current.name)
      if (this.current()?.version !== version) {
        return false
      }
      await rm(current.path, { force: true })
      if (this.pending?.version === version) {
        this.pending = null
      }
      this.revisions.set(current.name, (this.revisions.get(current.name) ?? 0) + 1)
      return true
    })
  }
}
