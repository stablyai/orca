import type * as Monaco from 'monaco-editor'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { ensurePierreThemes } from './markdown-monaco-theme-rules'
import {
  PLUGIN_GRAMMAR_DOCUMENT_DEADLINE_MS,
  PLUGIN_GRAMMAR_MODEL_CHARACTER_LIMIT,
  PLUGIN_GRAMMAR_MODEL_LINE_LIMIT
} from './plugin-grammar-protocol'

type Model = Monaco.editor.ITextModel
type Session = { id: number; ext: string; events: Monaco.IDisposable[] }
export type PierreCommand =
  | {
      type: 'range'
      session: number
      id: number
      ext: string
      code?: string
      startLine: number
      endLine: number
    }
  | { type: 'edit'; session: number; changes: readonly Monaco.editor.IModelContentChange[] }
  | { type: 'close'; session: number }
export type PierreReply = { session: number; id?: number; data: Uint32Array | null }

let worker: Worker | undefined
let nextId = 0
let idleTimer: ReturnType<typeof setTimeout> | undefined
// This LRU also bounds the worker’s live tokenizers via FIFO close messages.
const sessions = new BoundedMap<Model, Session>({ maxEntries: 8, onEvict: disposeSession })
const pending = new Map<number, (data: Uint32Array | null) => void>()

function stopWorker(): void {
  clearTimeout(idleTimer)
  worker?.terminate()
  worker = undefined
  for (const session of sessions.values()) {
    disposeSession(session)
  }
  sessions.clear()
  for (const finish of pending.values()) {
    finish(null)
  }
}

function send(message: PierreCommand): void {
  try {
    worker?.postMessage(message)
  } catch {
    stopWorker()
  }
}

function startWorker(): Worker {
  const instance = new Worker(new URL('./pierre-range-tokens.worker.ts', import.meta.url), {
    type: 'module'
  })
  instance.onmessage = ({ data }: MessageEvent<PierreReply>) => {
    if (data.data === null) {
      for (const [model, session] of sessions.entries()) {
        if (session.id === data.session) {
          close(model)
        }
      }
    }
    if (data.id !== undefined) {
      pending.get(data.id)?.(data.data)
    }
  }
  instance.onerror = instance.onmessageerror = () => {
    if (worker === instance) {
      stopWorker()
    }
  }
  return instance
}

function disposeSession(session: Session): void {
  session.events.forEach((event) => event.dispose())
  send({ type: 'close', session: session.id })
}

function close(model: Model): void {
  const session = sessions.peek(model)
  if (session) {
    sessions.delete(model)
    disposeSession(session)
  }
}

function withinLimit(model: Model): boolean {
  return (
    model.getValueLength() <= PLUGIN_GRAMMAR_MODEL_CHARACTER_LIMIT &&
    model.getLineCount() <= PLUGIN_GRAMMAR_MODEL_LINE_LIMIT
  )
}

function openSession(model: Model, ext: string): Session {
  close(model)
  const id = ++nextId
  const events = [
    model.onWillDispose(() => close(model)),
    model.onDidChangeLanguage(() => close(model)),
    model.onDidChangeContent((event) => {
      if (event.isFlush || event.isEolChange || !withinLimit(model)) {
        close(model)
        return
      }
      send({ type: 'edit', session: id, changes: event.changes })
    })
  ]
  const session = { id, ext, events }
  sessions.set(model, session)
  return session
}

function syntaxExtension(language: string, path: string): string | null {
  switch (language) {
    case 'typescript':
      return /\.tsx$/i.test(path) ? 'tsx' : 'ts'
    case 'javascript':
      return /\.jsx$/i.test(path) ? 'jsx' : 'js'
    case 'html':
      return /\.component\.html$/i.test(path) ? 'html' : null
    default:
      return null
  }
}

export async function pierreRangeTokens(
  monaco: Pick<typeof Monaco, 'editor'>,
  model: Model,
  path: string,
  range: Monaco.Range,
  token: Monaco.CancellationToken
): Promise<Uint32Array | null> {
  const ext = syntaxExtension(model.getLanguageId(), path)
  if (!ext || !withinLimit(model)) {
    return null
  }
  const version = model.getVersionId()
  const stale = (): boolean =>
    token.isCancellationRequested ||
    model.isDisposed() ||
    model.getVersionId() !== version ||
    syntaxExtension(model.getLanguageId(), path) !== ext
  try {
    await ensurePierreThemes(monaco)
    if (stale()) {
      return null
    }
    worker ??= startWorker()
    clearTimeout(idleTimer)
    idleTimer = setTimeout(stopWorker, 60_000)
    const existing = sessions.get(model)
    const session = existing?.ext === ext ? existing : openSession(model, ext)
    const code = existing === session ? undefined : model.getValue()
    const id = ++nextId
    const data = await new Promise<Uint32Array | null>((resolve) => {
      const timeout = setTimeout(stopWorker, PLUGIN_GRAMMAR_DOCUMENT_DEADLINE_MS)
      const cancellation = token.onCancellationRequested(() => pending.get(id)?.(null))
      pending.set(id, (result) => {
        pending.delete(id)
        cancellation.dispose()
        clearTimeout(timeout)
        resolve(result)
      })
      send({
        type: 'range',
        id,
        session: session.id,
        ext,
        code,
        startLine: range.startLineNumber - 1,
        endLine: range.endLineNumber
      })
    })
    return stale() ? null : data
  } catch {
    // Keep Monaco's lexical colors if the theme or worker chunk fails.
    close(model)
    return null
  }
}
