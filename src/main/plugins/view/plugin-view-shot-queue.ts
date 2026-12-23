import type { WebContents } from 'electron'

const lastShot = new WeakMap<WebContents, Promise<unknown>>()

/** Runs `shot` once every earlier shot on `contents` has ended, failed ones included.
 *  Why: the renderer keeps one capture state, and a later shot's begin moves an earlier one's panel. */
export function queuePluginShot<T>(contents: WebContents, shot: () => Promise<T>): Promise<T> {
  const next = (lastShot.get(contents) ?? Promise.resolve()).then(shot)
  lastShot.set(
    contents,
    next.catch(() => undefined)
  )
  return next
}
