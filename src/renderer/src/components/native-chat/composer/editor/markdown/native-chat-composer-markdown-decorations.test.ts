import { describe, expect, it } from 'vitest'
import type { PromptTextIndex } from './native-chat-composer-text-index'
import { revealDecorations } from './native-chat-composer-markdown-decorations'
import { readMarkdownSyntax } from './native-chat-composer-markdown-syntax'

// One paragraph per line, as the composer holds a draft, with offsets and positions in step.
function textIndex(text: string): PromptTextIndex {
  const starts = [0]
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) {
    starts.push(at + 1)
  }
  const line = (offset: number): number => {
    let number = 0
    while (number + 1 < starts.length && (starts[number + 1] ?? 0) <= offset) {
      number += 1
    }
    return number
  }
  return {
    text,
    line,
    paragraph: (number) => {
      const next = starts[number + 1]
      return { from: starts[number] ?? 0, to: next === undefined ? text.length : next - 1 }
    },
    position: (offset) => offset,
    offset: (position) => position
  }
}

function revealed(text: string, caret: number): string[] {
  const { syntax } = readMarkdownSyntax(text)
  return revealDecorations(textIndex(text), syntax, { from: caret, to: caret }).map(
    (decoration) => `${decoration.from}-${decoration.to}`
  )
}

describe('composer Markdown list items', () => {
  it.each(['-', '*'])('keeps a new %s item drawn as a bullet until text follows it', (marker) => {
    const text = `- first line\n${marker} `
    expect(revealed(text, text.length)).toEqual([])
  })

  it.each(['-', '*'])('reveals the %s marker while the caret is on it', (marker) => {
    const text = `- first line\n${marker} `
    expect(revealed(text, text.length - 1)).toEqual(['13-14'])
  })
})
