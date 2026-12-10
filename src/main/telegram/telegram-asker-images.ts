// A Telegram request's images for the turn: the files the connector saved when the message arrived.
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import type { AskerImages } from '../external-conversations/connector-asker-images'
import { collectAskerImages } from '../external-conversations/connector-asker-images'

// How prepareInboundTelegramText lists a saved file; images are the ones the turn can show.
const IMAGE_LINE = /^\[image: .+, saved at (.+)\]$/
const LISTED_LINE = /^\[(?:image|file): .+\]$/
const REMEMBERED_FILES = 500

// Only files this connector saved are read: a person can type a line that looks like one, and it must
// not reach any other file on this computer.
const savedImages = new Set<string>()

/** Notes an image the connector saved, so its line may hand it to the turn. */
export function rememberTelegramImage(path: string): void {
  savedImages.add(path)
  if (savedImages.size > REMEMBERED_FILES) {
    savedImages.delete(savedImages.values().next().value!)
  }
}

/** The saved images a request lists, in order. Only the lines at its very end are a list: the same
 *  words typed higher up are the person's own. */
export function telegramImagePaths(text: string): string[] {
  const lines = text.trimEnd().split('\n')
  const paths: string[] = []
  for (let i = lines.length - 1; i >= 0 && LISTED_LINE.test(lines[i]!); i -= 1) {
    const path = IMAGE_LINE.exec(lines[i]!)?.[1]
    if (path && savedImages.has(path)) {
      paths.unshift(path)
    }
  }
  return paths
}

export function telegramAskerImages(deps: {
  store: (name: string, bytes: Buffer) => Promise<string>
  budgetMs?: number
}): AskerImages {
  return async ({ asker, later, agent, signal }) => {
    const texts = [asker, ...(later ?? []).map((next) => next.asker)].flatMap((a) =>
      a ? [a.text] : []
    )
    const requests = texts.flatMap(telegramImagePaths)
    if (requests.length === 0) {
      return []
    }
    return await collectAskerImages({
      requests,
      agent,
      signal,
      budgetMs: deps.budgetMs,
      store: deps.store,
      fetchOne: async (path, maxBytes) =>
        (await stat(path)).size > maxBytes
          ? null
          : { name: basename(path), bytes: await readFile(path) }
    })
  }
}
