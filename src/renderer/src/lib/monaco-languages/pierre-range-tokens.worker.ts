import type { LiveTokenizer } from '@pierre/highlights/core'
import { PIERRE_TOKEN_PREFIX } from '../editor/appearance/plugin-monaco-token-rules'
import {
  SYNTAX_OVERLAY_TOKEN_TYPES,
  PIERRE_SCOPES,
  PIERRE_KEYWORD_SCOPES
} from './pierre-range-legend'
import type { PierreCommand, PierreReply } from './pierre-range-tokens'
import {
  forEachPierreToken,
  loadPierreRuntime,
  MAX_TOKENIZED_LINE_LENGTH,
  MINIMAL_THEME
} from './pierre-token-provider'

const sessions = new Map<number, LiveTokenizer>()
// Only scopes contain dots. Split once here to avoid constructing a legend key per token.
const legendsByExtension = new Map<string, Map<string, number>>()
SYNTAX_OVERLAY_TOKEN_TYPES.forEach((name, index) => {
  if (!name.startsWith(PIERRE_TOKEN_PREFIX)) {
    return
  }
  const dot = name.lastIndexOf('.')
  const ext = name.slice(dot + 1)
  let legend = legendsByExtension.get(ext)
  if (!legend) {
    legend = new Map()
    legendsByExtension.set(ext, legend)
  }
  legend.set(name.slice(PIERRE_TOKEN_PREFIX.length, dot), index)
})
const deferred = { renderRange: [0, 0] } as const

function tokenize(
  tokenizer: LiveTokenizer,
  tokenNames: readonly string[],
  ext: string,
  startLine: number,
  endLine: number
): Uint32Array<ArrayBuffer> {
  tokenizer.flush(endLine)
  tokenizer.pause()
  const legend = legendsByExtension.get(ext)
  const data: number[] = []
  for (let line = startLine; line < endLine; line++) {
    const lineLength = tokenizer.getLineLength(line)
    if (lineLength === 0 || lineLength >= MAX_TOKENIZED_LINE_LENGTH) {
      continue
    }
    const text = tokenizer.getLineText(line)
    const add = (scope: string, start: number, length: number): void => {
      const index = legend?.get(scope)
      if (index !== undefined) {
        data.push(line, start, length, index)
      }
    }
    forEachPierreToken(tokenizer, line, tokenNames, (start, end, name) => {
      const scope = PIERRE_SCOPES.get(name)
      if (!scope) {
        return
      }
      if (name.startsWith('keyword') || name === 'operator') {
        // Pierre can merge adjacent keywords or operators with different TextMate scopes.
        for (const word of text.slice(start, end).matchAll(/=>|[^\s=]+|=/g)) {
          add(PIERRE_KEYWORD_SCOPES.get(word[0]) ?? scope, start + word.index, word[0].length)
        }
      } else {
        const run = text.slice(start, end)
        const value = run.trim()
        if (value) {
          add(scope, start + run.indexOf(value), value.length)
        }
      }
    })
  }
  return new Uint32Array(data)
}

function close(session: number): void {
  sessions.get(session)?.dispose()
  sessions.delete(session)
}

// Every command awaits the same initialization so edits and releases stay in send order.
globalThis.onmessage = async ({ data: message }: MessageEvent<PierreCommand>) => {
  const { session } = message
  try {
    const runtime = await loadPierreRuntime()
    if (message.type === 'close') {
      close(session)
      return
    }
    if (message.type === 'edit') {
      const tokenizer = sessions.get(session)
      if (!tokenizer) {
        return
      }
      tokenizer.applyEdits(
        message.changes.map(({ range, text }) => ({
          range: {
            start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
            end: { line: range.endLineNumber - 1, character: range.endColumn - 1 }
          },
          newText: text
        })),
        deferred
      )
      tokenizer.pause()
      return
    }
    const { id, code, ext, startLine, endLine } = message
    if (code !== undefined) {
      sessions.get(session)?.dispose()
      sessions.set(
        session,
        new runtime.LiveTokenizer({
          code,
          lang: ext === 'html' ? 'angular-html' : ext,
          theme: MINIMAL_THEME,
          tokenizeMaxLineLength: MAX_TOKENIZED_LINE_LENGTH,
          ...deferred
        })
      )
    }
    const tokenizer = sessions.get(session)
    const data = tokenizer ? tokenize(tokenizer, runtime.tokenNames, ext, startLine, endLine) : null
    globalThis.postMessage({ id, session, data } satisfies PierreReply, {
      transfer: data ? [data.buffer] : []
    })
  } catch {
    close(session)
    globalThis.postMessage({
      session,
      id: message.type === 'range' ? message.id : undefined,
      data: null
    } satisfies PierreReply)
  }
}
