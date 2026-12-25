// What this computer keeps, across restarts, of phones opened by sign-in: the ones removed here,
// and the ones already told of, in a notice and by email.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import { isUnreadableError } from '../../shared/secure-storage/secure-file'
import { writeSecureFileAsync } from '../../shared/secure-storage/secure-file-async-write'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

const FILENAME = 'orca-account-phones.json'
// Of each, the newest.
const MAX_KEPT = 500

const Saved = lazyZodSchema(() =>
  z.object({
    removed: z.array(
      z.object({ accountId: z.string(), sessionId: z.string(), signedOut: z.boolean() })
    ),
    announced: z.array(z.string()),
    emailed: z.array(z.string())
  })
)

export class AccountPhonesStore {
  private readonly path: string
  private removed: z.infer<typeof Saved>['removed'] = []
  private readonly told: Record<'announced' | 'emailed', string[]> = { announced: [], emailed: [] }
  private loaded: Promise<void> | null = null
  private writes: Promise<void> = Promise.resolve()
  // Removed phones in the file itself; a failed write leaves the last one in place.
  private removedOnDisk: readonly string[] = []
  private unsaved = false
  // A file that could not be read is read again, and never written over.
  private unreadable = false

  constructor(userDataPath: string) {
    this.path = join(userDataPath, FILENAME)
  }

  load(): Promise<void> {
    this.loaded ??= readFile(this.path, 'utf8')
      .then((text) => Saved.parse(JSON.parse(text)))
      .then(
        ({ removed, announced, emailed }) => {
          this.unreadable = false
          this.removedOnDisk = removed.map(({ sessionId }) => sessionId)
          const again = this.removedSessionIds()
          this.removed.unshift(...removed.filter((phone) => !again.includes(phone.sessionId)))
          this.told.announced.unshift(...announced)
          this.told.emailed.unshift(...emailed)
        },
        (error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') {
            console.warn('[phone-access] could not read the removed phones', error)
          }
          this.unreadable = isUnreadableError(error)
          if (this.unreadable) {
            this.loaded = null
          }
        }
      )
    return this.loaded
  }

  removedSessionIds(): string[] {
    return this.removed.map(({ sessionId }) => sessionId)
  }

  /** Removed at once in memory; resolves once a save was tried. */
  remove({ accountId, sessionId }: { accountId: string; sessionId: string }): Promise<void> {
    if (!this.removedSessionIds().includes(sessionId)) {
      this.removed = [...this.removed, { accountId, sessionId, signedOut: false }].slice(-MAX_KEPT)
    }
    return this.save()
  }

  /** This account's removed phones that the sign-in service has not signed out yet. */
  toSignOut(accountId: string): string[] {
    return this.removed.flatMap((phone) =>
      phone.accountId === accountId && !phone.signedOut ? [phone.sessionId] : []
    )
  }

  async signedOut(sessionId: string): Promise<void> {
    const phone = this.removed.find((each) => each.sessionId === sessionId)
    if (phone && !phone.signedOut) {
      phone.signedOut = true
      await this.save()
    }
  }

  wasTold(how: 'announced' | 'emailed', sessionId: string): boolean {
    return this.told[how].includes(sessionId)
  }

  noteTold(how: 'announced' | 'emailed', sessionId: string): void {
    this.told[how] = [...this.told[how], sessionId].slice(-MAX_KEPT)
    void this.save()
  }

  /** Whether this removal outlives a restart. */
  isRemovalSaved(sessionId: string): boolean {
    return this.removedOnDisk.includes(sessionId)
  }

  /** Writes again what an earlier write could not. */
  retrySave(): Promise<void> {
    return this.unsaved ? this.save() : this.writes
  }

  private save(): Promise<void> {
    this.unsaved = true
    this.writes = this.writes
      .then(() => this.load())
      .then(async () => {
        if (this.unreadable) {
          throw new Error('the saved phones could not be read')
        }
        this.unsaved = false
        const written = this.removedSessionIds()
        await writeSecureFileAsync(
          this.path,
          JSON.stringify({ removed: this.removed, ...this.told }),
          { durable: 'compatible', onPublished: () => (this.removedOnDisk = written) }
        )
      })
      .catch((error: unknown) => {
        this.unsaved = true
        console.warn('[phone-access] could not save the removed phones', error)
      })
    return this.writes
  }
}
