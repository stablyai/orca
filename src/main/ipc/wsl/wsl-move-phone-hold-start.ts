/**
 * When a phone hold without a usable date began, kept across launches so that it can end. A file
 * that can't be read or written only makes the hold start again.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { writeSecureFileAsync } from '../../../shared/secure-storage/secure-file-async-write'
import { isPlainRecord } from '../../../shared/validation/plain-record'

const FILE_NAME = 'wsl-move-phone-hold.json'

export class PhoneHoldStart {
  private readonly path: string
  /** Null until read. */
  private saved: Record<string, number> | null = null
  private writing: Promise<void> = Promise.resolve()
  readonly loaded: Promise<void>

  constructor(userDataPath: string) {
    this.path = join(userDataPath, FILE_NAME)
    this.loaded = this.load()
  }

  /**
   * When each of `reasons` was first noticed. The others end, unless `othersMayHold`: a list that
   * isn't read yet says nothing about them.
   */
  since(
    reasons: readonly string[],
    now: number,
    othersMayHold: boolean
  ): (reason: string) => number {
    const saved = this.saved
    if (!saved) {
      return () => now
    }
    // A start later than now was written while the clock was ahead.
    const next: Record<string, number> = othersMayHold ? { ...saved } : {}
    for (const reason of reasons) {
      next[reason] = Math.min(saved[reason] ?? now, now)
    }
    if (
      Object.keys(next).length !== Object.keys(saved).length ||
      reasons.some((reason) => saved[reason] !== next[reason])
    ) {
      this.saved = next
      this.writing = this.writing.then(() => save(this.path, next))
    }
    return (reason) => next[reason] ?? now
  }

  /** Resolves once every start noted so far is on disk. */
  settled(): Promise<void> {
    return this.writing
  }

  private async load(): Promise<void> {
    let text: string
    try {
      text = await readFile(this.path, 'utf8')
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        this.saved = {}
      } else {
        console.warn('[wsl-move] Could not read the phone holds:', error)
      }
      return
    }
    this.saved = startsIn(text)
  }
}

async function save(path: string, starts: Record<string, number>): Promise<void> {
  try {
    if (!(await writeSecureFileAsync(path, JSON.stringify(starts), { durable: 'compatible' }))) {
      console.warn('[wsl-move] Saved a phone hold without restricting access to its file')
    }
  } catch (error) {
    console.warn('[wsl-move] Could not save a phone hold:', error)
  }
}

function startsIn(text: string): Record<string, number> {
  try {
    const value: unknown = JSON.parse(text)
    return isPlainRecord(value)
      ? Object.fromEntries(
          Object.entries(value).filter(
            (entry): entry is [string, number] =>
              typeof entry[1] === 'number' && Number.isFinite(entry[1])
          )
        )
      : {}
  } catch {
    return {}
  }
}
