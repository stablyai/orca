// Which item numbers an agent's link may name (connector-item-links.ts), read for the profile in use
// before a post leaves: items are never deleted, so every number up to the profile's newest is one.
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { botItemsStoreFile } from './bot-items-input'

export class BotItemNumbers {
  private newest: { path: string; number: number } | null = null
  private reading: { path: string; done: Promise<void> } | null = null

  /** `readNewest`: the newest number in the profile's store now, 0 when it has no items file. */
  constructor(private readonly readNewest: () => Promise<number>) {}

  /** Whether a number names an item in the profile in use, read first when this profile's newest
   *  isn't yet; null when it can't be read. */
  async known(): Promise<((number: number) => boolean) | null> {
    const path = botItemsStoreFile(getProfileUserDataPath())
    if (this.newest?.path !== path) {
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
    const done = this.readNewest().then((number) => this.raise(path, number))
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

  /** An item this profile just wrote; raises only a number already read, as it may be an older one. */
  saw(number: number): void {
    const path = botItemsStoreFile(getProfileUserDataPath())
    if (this.newest?.path === path) {
      this.raise(path, number)
    }
  }

  private raise(path: string, number: number): void {
    if (this.newest?.path !== path || this.newest.number < number) {
      this.newest = { path, number }
    }
  }
}
