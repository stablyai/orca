import { expect, it } from 'vitest'
import { buildProcessIndex, parsePsOutput } from '../../../memory/process-index'
import { codexServerOwnMemory } from './codex-shared-server-memory-ceiling'

it('rejects an unreadable resident tree while counting a measured zero', () => {
  const root = process.pid
  const child = root + 1
  const complete = buildProcessIndex(
    parsePsOutput(`${root} 1 0 0 sh\n${child} ${root} 0 2048 codex\n`, true),
    null,
    'rss'
  )
  const incomplete = buildProcessIndex(
    parsePsOutput(`${root} 1 0 0 sh\n${child} ${root} 0 - codex\n`, true),
    null,
    'rss'
  )
  expect(codexServerOwnMemory(complete, root)).toBe(2_097_152)
  expect(codexServerOwnMemory(incomplete, root)).toBeNull()
})
