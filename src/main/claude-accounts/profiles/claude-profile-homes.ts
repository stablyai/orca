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

/** Whether `home` is a real folder, read off the main thread's event loop. */
export async function isClaudeProfileHomeDirectory(home: string): Promise<boolean> {
  const stats = await lstat(home).catch(() => null)
  return stats?.isDirectory() ?? false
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

type ProfileHomes = { homes: string[]; complete: boolean; failure?: { error: unknown } }

async function listClaudeProfileHomesWithCompletenessAsync(
  dataRoot: string
): Promise<ProfileHomes> {
  const root = join(dataRoot, 'claude-profiles')
  let complete = true
  let failure: ProfileHomes['failure']
  const failed = (error: unknown) => {
    complete = false
    if (!isDefinitiveAbsence(error)) {
      failure ??= { error }
    }
    return null
  }
  const entries = (await readdir(root, { withFileTypes: true }).catch(failed)) ?? []
  const homes = await Promise.all(
    entries.map(async (entry) => {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) {
        return null
      }
      const home = join(root, entry.name, 'home')
      const info = await lstat(home).catch(failed)
      if (!info?.isDirectory()) {
        // An account dir without home yet can gain one without touching claude-profiles's mtime.
        complete = false
        return null
      }
      return home
    })
  )
  return { homes: homes.filter((home) => home !== null), complete, failure }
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
    promise: Promise<ProfileHomes>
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

  async accountHomesAsync(options?: { strictErrors?: boolean }): Promise<string[]> {
    const generation = this.generation
    const root = join(this.dataRoot, 'claude-profiles')
    const dirInfo = await stat(root, { bigint: true }).catch((error: unknown) => {
      if (options?.strictErrors && !isDefinitiveAbsence(error)) {
        throw error
      }
      return null
    })
    if (!dirInfo?.isDirectory()) {
      if (this.generation === generation) {
        this.cachedHomes = null
      }
      return []
    }
    const signature = `${fileStatSignature(dirInfo)}:${dirInfo.nlink}`
    if (
      this.cachedHomes &&
      this.cachedHomes.generation === generation &&
      this.cachedHomes.signature === signature
    ) {
      return [...this.cachedHomes.homes]
    }
    const read = async (promise: Promise<ProfileHomes>) => {
      const { homes, failure } = await promise
      if (options?.strictErrors && failure) {
        throw failure.error
      }
      return [...homes]
    }
    if (this.pendingHomes?.generation === generation && this.pendingHomes.signature === signature) {
      return read(this.pendingHomes.promise)
    }
    const promise = listClaudeProfileHomesWithCompletenessAsync(this.dataRoot)
      .then(({ homes, complete, failure }) => {
        const sorted = homes.sort()
        if (this.generation === generation) {
          this.cachedHomes = complete ? { generation, signature, homes: sorted } : null
        }
        return { homes: sorted, complete, failure }
      })
      .finally(() => {
        if (this.pendingHomes?.promise === promise) {
          this.pendingHomes = null
        }
      })
    this.pendingHomes = { generation, signature, promise }
    return read(promise)
  }
}
