import { readlink, realpath } from 'node:fs/promises'
import { basename, dirname, join, parse, resolve } from 'node:path'
import {
  watchDirectoryEntries,
  type DirectoryEntryWatch
} from '../filesystem/directory-entry-watch'

const RETRY_MS = 60_000
const MAX_LINKS = 40
const SEPARATOR = process.platform === 'win32' ? /[\\/]+/ : /\/+/

/** After `ready`, a read misses no later change. */
export type SettingsFileWatch = { close: () => void; ready: Promise<void> }

/** The file, every link it goes through, and where it ends, which may not exist. */
async function linkChain(path: string): Promise<{ entries: Set<string>; complete: boolean }> {
  const entries = new Set<string>()
  let root = parse(resolve(path)).root
  let current = root
  const queue = resolve(path).slice(root.length).split(SEPARATOR).filter(Boolean)
  for (let links = 0, part = queue.shift(); part !== undefined; part = queue.shift()) {
    if (part === '.' || part === '..') {
      current = part === '..' ? dirname(current) : current
      continue
    }
    const next = join(current, part)
    const link = links < MAX_LINKS ? await readlink(next).catch(() => null) : null
    if (link !== null) {
      links += 1
      if (current !== root) {
        entries.add(next)
      }
      const targetRoot = parse(link).root
      root = targetRoot ? parse(resolve(current, targetRoot)).root : root
      current = targetRoot ? root : current
      queue.unshift(...link.slice(targetRoot.length).split(SEPARATOR).filter(Boolean))
    } else {
      current = next
      if (queue.length === 0 && current !== root) {
        entries.add(current)
      }
    }
  }
  const target = await realpath(path).catch(() => null)
  if (target !== null && target !== parse(target).root) {
    entries.add(target)
  }
  return { entries, complete: target !== null }
}

/** Watches the folder of each file in the chain, so replacing any of them is noticed. */
export function watchSettingsFile(path: string, onChange: () => void): SettingsFileWatch {
  let closed = false
  const watches = new Map<string, DirectoryEntryWatch>()
  const retries = new Set<ReturnType<typeof setTimeout>>()

  const retryLater = (): void => {
    const timer = setTimeout(() => {
      retries.delete(timer)
      changed()
    }, RETRY_MS)
    timer.unref?.()
    retries.add(timer)
  }

  const followLinks = async (): Promise<void> => {
    const { entries, complete } = await linkChain(path)
    if (closed) {
      return
    }
    for (const [entry, watch] of watches) {
      // A file that is briefly missing usually comes back in the same place.
      if (complete && !entries.has(entry)) {
        watches.delete(entry)
        watch.close()
      }
    }
    for (const entry of entries) {
      if (!watches.has(entry)) {
        const watch = watchDirectoryEntries(dirname(entry), [basename(entry)], changed, () => {
          watches.delete(entry)
          retryLater()
        })
        watches.set(entry, watch)
      }
    }
    await Promise.all([...watches.values()].map((watch) => watch.ready))
  }

  // One at a time, so an older look at the links never replaces a newer one.
  let following = followLinks()
  function changed(): void {
    following = following.then(followLinks)
    void following.then(() => !closed && onChange())
  }

  return {
    ready: following,
    close: () => {
      closed = true
      retries.forEach(clearTimeout)
      watches.forEach((watch) => watch.close())
    }
  }
}
