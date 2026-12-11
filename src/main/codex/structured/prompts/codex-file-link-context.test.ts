import { expect, it } from 'vitest'
import { CodexFileLinkContext, codexFileLinkContextForThread } from './codex-file-link-context'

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
  const context = new CodexFileLinkContext('0.171.0', true)
  context.compacted('compact-one')
  expect(Object.keys(context.entries())).toEqual(['orca_file_links'])
})

it.each(['0.136.0', undefined])(
  'does not reuse keys across acquisitions of a kept server (version %s)',
  (version) => {
    const original = new CodexFileLinkContext(version)
    const reopened = new CodexFileLinkContext(version, true)
    const reopenedAgain = new CodexFileLinkContext(version, true)
    const initial = reopened.entries()
    expect(Object.keys(initial)).not.toEqual(Object.keys(original.entries()))
    expect(Object.keys(initial)).not.toEqual(Object.keys(reopenedAgain.entries()))
    expect(reopened.entries()).toEqual(initial)
    reopened.compacted('compact-one')
    expect(Object.keys(reopened.entries())).not.toEqual(Object.keys(initial))
    expect(Object.values(reopened.entries())).toEqual(Object.values(initial))
  }
)

it('refreshes context after compaction when the launch version was unavailable', () => {
  const context = new CodexFileLinkContext(undefined)
  const initial = context.entries()
  context.compacted('compact-one')
  expect(Object.keys(context.entries())).not.toEqual(Object.keys(initial))
})

it('does not add guidance to an unmarked resumed thread even on a kept server', () => {
  expect(codexFileLinkContextForThread({}, false, true)).toBeUndefined()
})
