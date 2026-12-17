import { detectType } from 'pele/core'

export function terminalMermaidSource(selection: string): string | null {
  // Match the renderer's input limit before scanning a large scrollback selection.
  if (selection.length > 100_000) {
    return null
  }
  const text = selection.trim().replaceAll('\r\n', '\n')
  const fence = /^(`{3,}|~{3,})[ \t]*mermaid[ \t]*\n/i.exec(text)
  if (fence) {
    const body = text.slice(fence[0].length)
    const close = /^[ \t]*(`{3,}|~{3,})[ \t]*$/m.exec(body)
    if (!close || !close[1].startsWith(fence[1]) || close.index + close[0].length !== body.length) {
      return null
    }
    return body.slice(0, close.index).trim() || null
  }

  // Malformed front matter in unrelated terminal text must never break the menu.
  try {
    return detectType(text) ? text : null
  } catch {
    return null
  }
}
