import { expect, it } from 'vitest'
import { CodexFileLinkContext } from './codex-file-link-context'

it('rekeys old Codex context once per compaction without resending on an ordinary turn', () => {
  const context = new CodexFileLinkContext('0.136.0')
  const initial = context.entries()
  context.compacted('compact-one')
  const refreshed = context.entries()
  expect(Object.keys(initial)).toEqual(['orca_file_links'])
  expect(Object.keys(refreshed)).toEqual(['orca_file_links_1'])
  expect(Object.values(refreshed)).toEqual(Object.values(initial))
  context.compacted('compact-one')
  expect(context.entries()).toEqual(refreshed)
  context.compacted('compact-two')
  expect(Object.keys(context.entries())).toEqual(['orca_file_links_2'])
})

it('keeps one key on Codex versions that retain context through compaction', () => {
  const context = new CodexFileLinkContext('0.171.0')
  context.compacted('compact-one')
  expect(Object.keys(context.entries())).toEqual(['orca_file_links'])
})
