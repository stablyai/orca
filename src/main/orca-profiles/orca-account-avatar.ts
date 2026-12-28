import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { readPngDimensions } from '../../shared/file-preview/raster-image-dimensions'
import { ACCOUNT_AVATAR_SIZE, accountAvatarKey } from '../../shared/orca-profiles/account-avatar'
import type { OrcaAccountAvatarSnapshot } from '../../shared/orca-profiles/orca-profiles'
import { writeFileAtomically } from '../filesystem/atomic-file-publication'

export type OrcaAccountAvatarSession = {
  userId: string
  signInOrigin?: string
  profileId: string
  generation: number
}

const MAX_BYTES = 128 * 1024
const PREFIX = 'data:image/png;base64,'

function validThumbnail(bytes: Buffer): boolean {
  const size = readPngDimensions(bytes)
  return (
    bytes.length <= MAX_BYTES &&
    size?.width === ACCOUNT_AVATAR_SIZE &&
    size.height === ACCOUNT_AVATAR_SIZE
  )
}

function readThumbnail(path: string): string | null {
  try {
    const stat = statSync(path)
    if (!stat.isFile() || stat.size > MAX_BYTES) {
      return null
    }
    const bytes = readFileSync(path)
    return validThumbnail(bytes) ? `${PREFIX}${bytes.toString('base64')}` : null
  } catch {
    return null
  }
}

export class OrcaAccountAvatarStore {
  private revision = 0
  private pending: { version: string; id: string } | null = null

  constructor(
    private readonly session: () => OrcaAccountAvatarSession | null,
    private readonly userDataPath: () => string,
    private readonly isDecodable: (bytes: Buffer) => boolean
  ) {}

  private current() {
    const session = this.session()
    if (!session) {
      return null
    }
    const { profileId, signInOrigin, userId, generation } = session
    const key = accountAvatarKey(profileId, signInOrigin, userId)
    const version = JSON.stringify([key, generation, this.revision])
    const name = createHash('sha256')
      .update(JSON.stringify([signInOrigin, userId]))
      .digest('hex')
    const directory = join(this.userDataPath(), 'account-avatars')
    return { key, version, directory, path: join(directory, `${name}.png`) }
  }

  read(): OrcaAccountAvatarSnapshot | null {
    const current = this.current()
    if (!current) {
      return null
    }
    return { key: current.key, version: current.version, src: readThumbnail(current.path) }
  }

  begin(version: string): string | null {
    const current = this.current()
    if (!current || current.version !== version) {
      return null
    }
    this.pending = { version, id: randomUUID() }
    return this.pending.id
  }

  // No await between checking the live session and publishing or removing the file.
  save(id: string, src: string): boolean {
    const current = this.current()
    if (
      !current ||
      !this.pending ||
      this.pending.id !== id ||
      this.pending.version !== current.version
    ) {
      return false
    }
    this.pending = null
    if (
      typeof src !== 'string' ||
      src.length > PREFIX.length + Math.ceil(MAX_BYTES / 3) * 4 ||
      !src.startsWith(PREFIX)
    ) {
      return false
    }
    const bytes = Buffer.from(src.slice(PREFIX.length), 'base64')
    if (!validThumbnail(bytes) || !this.isDecodable(bytes)) {
      return false
    }
    mkdirSync(current.directory, { recursive: true, mode: 0o700 })
    writeFileAtomically(current.path, bytes, { mode: 0o600 })
    this.revision++
    return true
  }

  reset(version: string): boolean {
    const current = this.current()
    if (!current || current.version !== version) {
      return false
    }
    rmSync(current.path, { force: true })
    this.pending = null
    this.revision++
    return true
  }
}
