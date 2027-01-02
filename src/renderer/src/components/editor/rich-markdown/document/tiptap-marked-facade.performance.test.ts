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

const label = (index: number): string => `d${String(index).padStart(3, '0')}`

// Guards #103792: finding labels in a raw HTML block reread the rest of it at every bracket.
it.each([
  ['unfinished links', 10, 10, (index: number) => `[${label(index)}](`],
  ['unfinished links', 100, 100, (index: number) => `[${label(index)}](`],
  ['escaped brackets', 10, 0, () => '\\['],
  ['escaped brackets', 100, 0, () => '\\['],
  ['escaped labels', 10, 0, (index: number) => `\\[${label(index)}]`],
  ['escaped labels', 100, 0, (index: number) => `\\[${label(index)}]`]
])('finds labels in linear work: %s, %i', (_name, count, expected, fragment) => {
  const source = repeat(count, fragment)
  const definitions = new Map(
    Array.from({ length: count }, (_, index) => [label(index), { href: `/target${index}` }])
  )
  const { exec } = RegExp.prototype
  let work = 0
  const execSpy = vi.spyOn(RegExp.prototype, 'exec').mockImplementation(function (
    this: RegExp,
    text: string
  ) {
    const start = this.lastIndex
    const match = exec.call(this, text)
    if (source.endsWith(text)) {
      // A search may read its whole range again from every `[` in it.
      const range = text.slice(start, match && this.global ? this.lastIndex : undefined)
      work += range.length * (range.split('[').length - 1)
    }
    return match
  })
  let found = 0
  try {
    found = findUsedDefinitions(source, definitions).length
  } finally {
    execSpy.mockRestore()
  }
  expect(found).toBe(expected)
  expect(work).toBeLessThanOrEqual(source.length)
})
