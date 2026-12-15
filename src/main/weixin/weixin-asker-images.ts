// The images this connector saved when a message arrived, for that conversation's turn to show.
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import type { AskerImages } from '../external-conversations/connector-asker-images'
import { collectAskerImages } from '../external-conversations/connector-asker-images'

// How prepareWeixinMedia lists a saved file; only images are ones a turn can show.
const IMAGE_LINE = /^\[image: .+, saved at (.+)\]$/
const LISTED_LINE = /^\[(?:image|file): .+\]$/
const REMEMBERED_FILES = 500
const REMEMBERED_CONVERSATIONS = 50

// Keyed by conversation, so a path saved in one chat is never a list entry in another. Only files
// this connector itself saved are read: a person can type a line that looks like one, and it must
// not hand the turn any other file on this computer.
const savedImages = new Map<string, Set<string>>()

export function rememberWeixinImage(conversation: string, path: string): void {
  let paths = savedImages.get(conversation)
  if (!paths) {
    paths = new Set()
    savedImages.set(conversation, paths)
  }
  paths.add(path)
  if (paths.size > REMEMBERED_FILES) {
    paths.delete(paths.values().next().value!)
  }
  while (savedImages.size > REMEMBERED_CONVERSATIONS) {
    savedImages.delete(savedImages.keys().next().value!)
  }
}

/** The saved images a request lists. Only the lines at its very end are a list: the same words
 *  typed higher up are the person's own. */
export function weixinImagePaths(conversation: string, text: string): string[] {
  const saved = savedImages.get(conversation)
  if (!saved) {
    return []
  }
  const lines = text.trimEnd().split('\n')
  const paths: string[] = []
  for (let i = lines.length - 1; i >= 0 && LISTED_LINE.test(lines[i]!); i -= 1) {
    const path = IMAGE_LINE.exec(lines[i]!)?.[1]
    if (path && saved.has(path)) {
      paths.unshift(path)
    }
  }
  return paths
}

export function weixinAskerImages(deps: {
  store: (name: string, bytes: Buffer) => Promise<string>
  budgetMs?: number
}): AskerImages {
  return async ({ conversation, asker, later, agent, signal }) => {
    const texts = [asker, ...(later ?? []).map((next) => next.asker)].flatMap((a) =>
      a ? [a.text] : []
    )
    const requests = texts.flatMap((text) => weixinImagePaths(conversation.externalId, text))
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
