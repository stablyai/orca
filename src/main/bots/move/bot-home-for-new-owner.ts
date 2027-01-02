// Which of a bot's home goes to a new owner, by the names in it.
import { join } from 'node:path'
import { lstat, readdir } from '../../filesystem/asar-transparent-fs'

/** Orca writes these in the home, so nobody misses them where they don't come along. */
const ORCAS_OWN = ['AGENTS.md', 'CLAUDE.md', 'import', 'webhook-calls']

export const isNamedThatItStays = (name: string) =>
  !name.startsWith('.') && !ORCAS_OWN.includes(name)

/** Those of `names` that `only` means, each with the name it goes by there: the disk may find it here by another
 *  spelling, which another disk wouldn't. */
export async function comingOf(
  home: string,
  names: readonly string[],
  only: readonly string[]
): Promise<ReadonlyMap<string, string>> {
  const found = await Promise.all(
    only.map(async (meant): Promise<[string, string]> => {
      const other = names.find((name) => name.toLowerCase() === meant.toLowerCase())
      if (names.includes(meant) || !other) {
        return [meant, meant]
      }
      const [one, same] = await Promise.all(
        [meant, other].map((name) => lstat(join(home, name)).catch(() => null))
      )
      return one && same && one.dev === same.dev && one.ino === same.ino
        ? [other, meant]
        : [meant, meant]
    })
  )
  return new Map(found)
}

/** What of the home `only` leaves behind, as it is named once the bot has moved. */
export async function staysOf(home: string, only: readonly string[]): Promise<string[]> {
  const names = await readdir(home)
  const coming = await comingOf(home, names, only)
  return names.filter((name) => !coming.has(name) && isNamedThatItStays(name))
}
