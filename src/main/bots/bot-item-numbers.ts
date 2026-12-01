// Which item numbers an agent's link may name (bot-item-references.ts), answered without a store read
// as a post leaves: items are never deleted, so every number up to the profile's newest is an item.
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { botItemsStoreFile } from './bot-items-input'
import type { BotItemsRemote } from './bot-items-ops'

export class BotItemNumbers {
  private newest: { path: string; number: number } | null = null

  /** The store at `path` as it opens, its newest number read. */
  opened<S extends Pick<BotItemsRemote, 'newestNumber'>>(path: string, store: S): S {
    void store.newestNumber().then(
      (number) => this.raise(path, number),
      (error: unknown) => console.warn('[bot-items] could not read the newest item number', error)
    )
    return store
  }

  /** An item this profile just wrote. */
  saw(number: number): void {
    this.raise(botItemsStoreFile(getProfileUserDataPath()), number)
  }

  has(number: number): boolean {
    const { newest } = this
    return (
      newest !== null &&
      newest.path === botItemsStoreFile(getProfileUserDataPath()) &&
      number >= 1 &&
      number <= newest.number
    )
  }

  private raise(path: string, number: number): void {
    if (this.newest?.path !== path || this.newest.number < number) {
      this.newest = { path, number }
    }
  }
}
