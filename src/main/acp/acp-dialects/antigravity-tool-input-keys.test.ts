import { describe, expect, it } from 'vitest'
import { diffFromToolCall } from '../../../shared/native-chat/tools/native-chat-diff'
import { describeToolInput } from '../../../shared/native-chat/tools/native-chat-tool-summary'
import { ANTIGRAVITY_ACP_DIALECT } from './antigravity-dialect'

function normalizedInput(rawInput: unknown): unknown {
  return ANTIGRAVITY_ACP_DIALECT.normalizeToolUpdate?.({ toolCallId: 'call-1', rawInput }).rawInput
}

describe('Antigravity tool input keys', () => {
  it('maps a capitalised Path so a read row names the file', () => {
    const input = normalizedInput({ Path: '/p/README.md', StartLine: 70, EndLine: 120 })

    expect(input).toEqual({ file_path: '/p/README.md', StartLine: 70, EndLine: 120 })
    expect(describeToolInput(input)).toBe('/p/README.md')
  })

  it('maps the search and listing arguments so their rows name the query and directory', () => {
    expect(
      normalizedInput({ SearchPath: '/p/src', Query: 'TODO', MatchPerLine: true, Includes: [] })
    ).toEqual({ SearchPath: '/p/src', query: 'TODO', MatchPerLine: true, Includes: [] })
    expect(normalizedInput({ SearchDirectory: '/p', Pattern: '*.ts', Type: 'file' })).toEqual({
      directory: '/p',
      pattern: '*.ts',
      Type: 'file'
    })
    expect(normalizedInput({ DirectoryPath: '/p/src' })).toEqual({ directory: '/p/src' })
  })

  it('keeps a file_path or path the call already sends', () => {
    const withFilePath = { file_path: '/p/b.cc', Path: '/p/c.cc' }
    const withPath = { path: '/p/a.cc', Path: '/p/c.cc' }

    expect(normalizedInput(withFilePath)).toBe(withFilePath)
    expect(normalizedInput(withPath)).toBe(withPath)
  })

  it('turns every Edits entry into its own diff pair under one file header', () => {
    const input = normalizedInput({
      Path: '/p/a.cc',
      Edits: [{ Target: 'one', Replacement: 'ONE' }, null, { Target: 'two', Replacement: 'TWO' }]
    })

    expect(diffFromToolCall('edit_file', input)).toEqual([
      { kind: 'meta', text: '/p/a.cc' },
      { kind: 'del', text: 'one' },
      { kind: 'add', text: 'ONE' },
      { kind: 'del', text: 'two' },
      { kind: 'add', text: 'TWO' }
    ])
  })

  it('turns every multi_replace_file_content chunk into its own diff pair', () => {
    const input = normalizedInput({
      TargetFile: '/p/a.cc',
      ReplacementChunks: [
        { TargetContent: 'one', ReplacementContent: 'ONE', AllowMultiple: false },
        { TargetContent: 'two', ReplacementContent: 'TWO' }
      ]
    })

    expect(diffFromToolCall('multi_replace_file_content', input)).toEqual([
      { kind: 'meta', text: '/p/a.cc' },
      { kind: 'del', text: 'one' },
      { kind: 'add', text: 'ONE' },
      { kind: 'del', text: 'two' },
      { kind: 'add', text: 'TWO' }
    ])
  })

  it('reads a whole-file rewrite as additions', () => {
    const input = normalizedInput({ Path: '/p/a.cc', Replacement: 'one\ntwo' })

    expect(diffFromToolCall('edit_file', input)).toEqual([
      { kind: 'meta', text: '/p/a.cc' },
      { kind: 'add', text: 'one' },
      { kind: 'add', text: 'two' }
    ])
  })

  it('keeps Target on a call that is not an edit', () => {
    const input = normalizedInput({ Action: 'delete', Target: '/p/a.cc', Reason: 'cleanup' })

    expect(input).toEqual({ Action: 'delete', Target: '/p/a.cc', Reason: 'cleanup' })
  })

  it('reads a top-level Target and Replacement as one diff pair', () => {
    const input = normalizedInput({ Path: '/p/a.cc', Target: 'one', Replacement: 'ONE' })

    expect(diffFromToolCall('edit_file', input)).toEqual([
      { kind: 'meta', text: '/p/a.cc' },
      { kind: 'del', text: 'one' },
      { kind: 'add', text: 'ONE' }
    ])
  })

  it('leaves a lowercase input and a missing input untouched', () => {
    const rawInput = { file_path: '/p/a.cc', content: 'x' }

    expect(normalizedInput(rawInput)).toBe(rawInput)
    expect(
      ANTIGRAVITY_ACP_DIALECT.normalizeToolUpdate?.({ toolCallId: 'call-1', status: 'completed' })
    ).not.toHaveProperty('rawInput')
  })
})
