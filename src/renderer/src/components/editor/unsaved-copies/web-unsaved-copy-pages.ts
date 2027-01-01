// Which pages of this browser are open, and a word between them when a kept text comes or goes.

import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'

const NAME = 'orca-unsaved-copies'
const PAGE_LOCK = `${NAME}:`
const ANSWER_MS = 200

/** This page, as its live copies name it. */
export const unsavedCopyPageId = createNonSecureContextUuid()

let channel: BroadcastChannel | null = null
const answered = new Set<Set<string>>()
let onChanged = (): void => {}
const watched = new Set<string>()

const textOf = (data: unknown): string => (typeof data === 'string' ? data : '')

/** `onCopiesChanged` also runs when another page closed: its texts may be offered from then on. */
export function joinUnsavedCopyPages(onCopiesChanged: () => void): void {
  onChanged = onCopiesChanged
  channel = new BroadcastChannel(NAME)
  channel.onmessage = ({ data }) => {
    const [kind, page = ''] = textOf(data).split(' ')
    if (kind === 'who') {
      channel?.postMessage(`here ${unsavedCopyPageId}`)
    } else if (kind === 'here') {
      answered.forEach((pages) => pages.add(page))
    } else if (kind === 'changed') {
      onChanged()
    }
  }
  if (!navigator.locks) {
    // Plain-HTTP pages have no locks and answer each other instead.
    window.addEventListener('pagehide', announceCopiesChanged)
    return
  }
  // Held for the page's life. Told to the pages already open, so they watch for its end.
  void navigator.locks.request(PAGE_LOCK + unsavedCopyPageId, () => {
    announceCopiesChanged()
    return new Promise<never>(() => {})
  })
}

/** Its lock comes free when the page is gone, which can be a moment after this one is looked at. */
function watchPage(page: string): void {
  if (page === unsavedCopyPageId || watched.has(page)) {
    return
  }
  watched.add(page)
  void navigator.locks
    .request(PAGE_LOCK + page, () => {})
    .then(() => {
      watched.delete(page)
      onChanged()
    })
}

export function announceCopiesChanged(): void {
  channel?.postMessage('changed')
}

/** The other pages still open: the texts they type on are theirs. */
export async function openUnsavedCopyPages(answerMs = ANSWER_MS): Promise<ReadonlySet<string>> {
  if (navigator.locks) {
    const held = (await navigator.locks.query()).held ?? []
    const pages = new Set(
      held.flatMap(({ name }) => (name?.startsWith(PAGE_LOCK) ? name.slice(PAGE_LOCK.length) : []))
    )
    pages.forEach(watchPage)
    return pages
  }
  const pages = new Set<string>()
  answered.add(pages)
  channel?.postMessage('who')
  await new Promise((resolve) => setTimeout(resolve, answerMs))
  answered.delete(pages)
  return pages
}
