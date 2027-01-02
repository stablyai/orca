import { expect, it, vi } from 'vitest'
import { MarkdownManager } from '@tiptap/markdown'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { findUsedDefinitions } from './rich-markdown-reference-definitions'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'

const repeat = (count: number, line: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => line(index)).join('')

const paragraphs = (count: number): string => repeat(count, (index) => `Read [d${index}].\n\n`)
const mixedTasks = (count: number): string =>
  `- plain\n${repeat(count, () => '- [ ] task\n\n  [docs]\n\n')}`

// Guards #103792: marked lists all definitions per inline run, and nested task lists copied them.
it.each([
  ['linked paragraphs', 100, paragraphs],
  ['linked paragraphs', 1_000, paragraphs],
  ['mixed task lists', 10, mixedTasks],
  ['mixed task lists', 100, mixedTasks]
])('never lists or copies every definition per run: %s, %i', (_name, count, body) => {
  const codec = createRichMarkdownEditorCodec()
  const manager = new MarkdownManager({
    marked: codec.marked,
    extensions: createRichMarkdownExtensions({ codec })
  })
  const source = body(count) + repeat(count, (index) => `[d${index}]: /target${index}\n`)
  let visited = 0
  const countDefinitions = (value: unknown): void => {
    if (value && typeof value === 'object' && Object.hasOwn(value, 'd0')) {
      visited += Reflect.ownKeys(value).length
    }
  }
  const { keys, assign } = Object
  const keysSpy = vi.spyOn(Object, 'keys').mockImplementation((value: object) => {
    countDefinitions(value)
    return keys(value)
  })
  const assignSpy = vi.spyOn(Object, 'assign').mockImplementation((target, ...sources) => {
    sources.forEach(countDefinitions)
    return assign(target, ...sources)
  })
  try {
    codec.scopeDefinitions(() => manager.parse(source))
  } finally {
    keysSpy.mockRestore()
    assignSpy.mockRestore()
  }
  expect(visited).toBe(0)
})

// Guards #103792: an inline-link check per label rescanned the rest of a raw HTML block.
it.each([10, 100])('reads a raw HTML block of %i unfinished links once', (count) => {
  const label = (index: number): string => `d${String(index).padStart(3, '0')}`
  const source = repeat(count, (index) => `[${label(index)}](`)
  const definitions = new Map(
    Array.from({ length: count }, (_, index) => [label(index), { href: `/target${index}` }])
  )
  const { exec } = RegExp.prototype
  let scanned = 0
  const execSpy = vi.spyOn(RegExp.prototype, 'exec').mockImplementation(function (
    this: RegExp,
    text: string
  ) {
    const start = this.lastIndex
    const match = exec.call(this, text)
    // Each `[label]` match reads only up to its end; any other search may read all of `text`.
    if (text.includes('](')) {
      scanned += (match && this.global ? this.lastIndex : text.length) - start
    }
    return match
  })
  let found = 0
  try {
    found = findUsedDefinitions(source, definitions).length
  } finally {
    execSpy.mockRestore()
  }
  expect(found).toBe(count)
  expect(scanned).toBe(source.length)
})
