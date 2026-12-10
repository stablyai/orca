import { lstatSync, readdirSync } from 'node:fs'
import { access, lstat, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { fileStatSignature } from '../../filesystem/file-stat-signature'

/** Exclude linked history directories to avoid reading them twice. */
export function isDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory()
  } catch {
    return false
  }
}

export function listClaudeProfileHomes(dataRoot: string): string[] {
  const root = join(dataRoot, 'claude-profiles')
  let ids: string[]
  try {
    ids = readdirSync(root)
  } catch {
    return []
  }
  return ids.map((id) => join(root, id, 'home')).filter(isDirectory)
}

/** Adopted legacy folders (`claude-accounts/<id>/auth` with a profile.json) beside current homes. */
async function legacyProfileHomes(dataRoot: string): Promise<string[]> {
  const root = join(dataRoot, 'claude-accounts')
  const stat = (path: string) => lstat(path).catch(() => null)
  if (!(await stat(root))?.isDirectory()) {
    return []
  }
  const ids = await readdir(root).catch(() => [])
  const homes = await Promise.all(
    ids.map(async (id) => {
      const parent = join(root, id)
      if (
        !(await stat(parent))?.isDirectory() ||
        !(await stat(join(parent, 'profile.json')))?.isFile()
      ) {
        return null
      }
      const home = join(parent, 'auth')
      return (await stat(home))?.isDirectory() ? home : null
    })
  )
  return homes.filter((home) => home !== null)
}

async function listClaudeProfileHomesWithCompletenessAsync(
  dataRoot: string
): Promise<{ homes: string[]; complete: boolean }> {
  const root = join(dataRoot, 'claude-profiles')
  let complete = true
  const entries = await readdir(root, { withFileTypes: true }).catch(() => {
    complete = false
    return []
  })
  const [homes, legacy] = await Promise.all([
    Promise.all(
      entries.map(async (entry) => {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) {
          return null
        }
        const home = join(root, entry.name, 'home')
        const info = await lstat(home).catch(() => null)
        if (!info?.isDirectory()) {
          // An account dir without home yet can gain one without touching claude-profiles's mtime.
          complete = false
          return null
        }
        return home
      })
    ),
    legacyProfileHomes(dataRoot)
  ])
  // The cache keys on claude-profiles alone, so a listing with legacy folders is never cached.
  return {
    homes: [...homes.filter((home) => home !== null), ...legacy],
    complete: complete && legacy.length === 0
  }
}

export async function listClaudeProfileHomesAsync(dataRoot: string): Promise<string[]> {
  return (await listClaudeProfileHomesWithCompletenessAsync(dataRoot)).homes
}

/** Non-blocking marker and profile-home probes cached per router root for usage polling. */
export class ClaudeProfileHomesCache {
  private copiedLoginMarkerAbsent = false
  private copiedLoginMarkerCheck: Promise<boolean> | null = null
  private generation = 0
  private cachedHomes: { generation: number; signature: string; homes: string[] } | null = null
  private pendingHomes: {
    generation: number
    signature: string
    promise: Promise<string[]>
  } | null = null

  constructor(private readonly dataRoot: string) {}

  get copiedLoginMarkerKnownAbsent(): boolean {
    return this.copiedLoginMarkerAbsent
  }

  copiedLoginMarkerPath(): string {
    return join(this.dataRoot, 'claude-runtime-auth', 'system-default-auth.json')
  }

  invalidateAccountHomes(): void {
    this.generation += 1
    this.cachedHomes = null
    this.pendingHomes = null
  }

  async copiedLoginIntoSystemDefaultAsync(): Promise<boolean> {
    if (this.copiedLoginMarkerAbsent) {
      return false
    }
    if (!this.copiedLoginMarkerCheck) {
      this.copiedLoginMarkerCheck = access(this.copiedLoginMarkerPath())
        .then(
          () => true,
          (error: unknown) => {
            if (isDefinitiveAbsence(error)) {
              this.copiedLoginMarkerAbsent = true
            }
            return false
          }
        )
        .finally(() => {
          this.copiedLoginMarkerCheck = null
        })
    }
    return this.copiedLoginMarkerCheck
  }

  async accountHomesAsync(): Promise<string[]> {
    const generation = this.generation
    const root = join(this.dataRoot, 'claude-profiles')
    const dirInfo = await stat(root, { bigint: true }).catch(() => null)
    if (!dirInfo?.isDirectory()) {
      if (this.generation === generation) {
        this.cachedHomes = null
      }
      // A host with only adopted legacy folders still lists them.
      return (await legacyProfileHomes(this.dataRoot)).sort()
    }
    const signature = `${fileStatSignature(dirInfo)}:${dirInfo.nlink}`
    if (
      this.cachedHomes &&
      this.cachedHomes.generation === generation &&
      this.cachedHomes.signature === signature
    ) {
      return [...this.cachedHomes.homes]
    }
    if (this.pendingHomes?.generation === generation && this.pendingHomes.signature === signature) {
      return [...(await this.pendingHomes.promise)]
    }
    const promise = listClaudeProfileHomesWithCompletenessAsync(this.dataRoot)
      .then(({ homes, complete }) => {
        const sorted = homes.sort()
        if (this.generation === generation) {
          this.cachedHomes = complete ? { generation, signature, homes: sorted } : null
        }
        return sorted
      })
      .finally(() => {
        if (this.pendingHomes?.promise === promise) {
          this.pendingHomes = null
        }
      })
    this.pendingHomes = { generation, signature, promise }
    return [...(await promise)]
  }
}
