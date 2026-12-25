// Which item numbers an agent's link may name (connector-item-links.ts), read for the profile in use
// before a post leaves: items are never deleted, so every number up to the profile's newest is one.
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { botItemsStoreFile } from '../bot-items-input'

export class BotItemNumbers {
  /** `read` once the store has answered; until then it holds only writes seen since launch. */
  private newest: { path: string; number: number; read: boolean } | null = null
  private reading: { path: string; done: Promise<void> } | null = null

  /** `readNewest`: the newest number in the profile's store now, 0 when it has no items file. */
  constructor(private readonly readNewest: () => Promise<number>) {}

  /** Whether a number names an item in the profile in use, read first when this profile's newest
   *  isn't yet; null when it can't be read. */
  async known(): Promise<((number: number) => boolean) | null> {
    const path = botItemsStoreFile(getProfileUserDataPath())
    if (this.newest?.path !== path || !this.newest.read) {
      const reading = this.reading?.path === path ? this.reading.done : this.read(path)
      try {
        await reading
      } catch (error) {
        console.warn('[bot-items] could not read the newest item number', error)
        return null
      }
    }
    return (number) => this.newest?.path === path && number >= 1 && number <= this.newest.number
  }

  // One read per profile at a time; a failed one is asked again by the next post.
  private read(path: string): Promise<void> {
    const done = this.readNewest().then((number) => this.raise(path, number, true))
    this.reading = { path, done }
    void done
      .catch(() => {})
      .finally(() => {
        if (this.reading?.done === done) {
          this.reading = null
        }
      })
    return done
  }

  /** An item this profile just wrote, kept even during the first read, which may have missed it. The
   *  store is still read, as the item may be an older one. */
  saw(number: number): void {
    this.raise(botItemsStoreFile(getProfileUserDataPath()), number, false)
  }

  private raise(path: string, number: number, read: boolean): void {
    const before = this.newest?.path === path ? this.newest : { number: 0, read: false }
    this.newest = {
      path,
      number: Math.max(before.number, number),
      read: before.read || read
    }
  }
}
