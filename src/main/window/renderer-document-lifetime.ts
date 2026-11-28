import type { WebContents } from 'electron'

const documents = new WeakMap<WebContents, AbortSignal>()

/** A reload keeps the WebContents but retires its document once navigation commits. */
export function rendererDocumentLifetime(contents: WebContents): AbortSignal {
  if (contents.isDestroyed() || contents.isCrashed()) {
    return AbortSignal.abort()
  }
  const existing = documents.get(contents)
  if (existing) {
    return existing
  }
  const controller = new AbortController()
  const retire = (): void => {
    documents.delete(contents)
    contents.removeListener('did-navigate', retire)
    contents.removeListener('render-process-gone', retire)
    contents.removeListener('destroyed', retire)
    controller.abort()
  }
  documents.set(contents, controller.signal)
  contents.once('did-navigate', retire)
  contents.once('render-process-gone', retire)
  contents.once('destroyed', retire)
  return controller.signal
}
