import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../shared/testing/remove-temp-dirs.test-support'
import { discardCodeBuddyListingSession } from './codebuddy-listing-session-discard'

const SESSION_ID = '11111111-1111-4111-8111-111111111111'

describe('CodeBuddy listing session cleanup', () => {
  const roots: string[] = []

  afterEach(async () => {
    await removeTempDirs(roots.splice(0))
  })

  function createSessionFile(
    records: unknown[] | ((cwd: string) => unknown[]),
    id = SESSION_ID
  ): { path: string; home: string; cwd: string } {
    const root = mkdtempSync(join(tmpdir(), 'codebuddy-listing-'))
    roots.push(root)
    const home = join(root, 'home')
    const cwd = join(root, 'private-folder')
    const directory = join(home, 'projects', 'private-project')
    mkdirSync(directory, { recursive: true })
    mkdirSync(cwd, { recursive: true })
    const path = join(directory, `${id}.jsonl`)
    const resolved = typeof records === 'function' ? records(cwd) : records
    writeFileSync(path, resolved.map((record) => JSON.stringify(record)).join('\n'))
    return { path, home, cwd }
  }

  it('removes only the listing transcript whose recorded cwd matches the private folder', async () => {
    const { path, home, cwd } = createSessionFile((cwd) => [
      { type: 'message', sessionId: SESSION_ID, cwd },
      { type: 'message', role: 'user', content: 'list models' }
    ])
    const sibling = join(home, 'projects', 'private-project', 'kept.jsonl')
    writeFileSync(sibling, '{}')

    await discardCodeBuddyListingSession({
      sessionId: SESSION_ID,
      cwd,
      accountHomePath: home,
      runAgent: async () => ''
    })

    expect(existsSync(path)).toBe(false)
    expect(existsSync(sibling)).toBe(true)
  })

  it('keeps transcripts from another folder or with a different session id', async () => {
    const wrongCwd = createSessionFile([
      { type: 'message', sessionId: SESSION_ID, cwd: '/somewhere/else' }
    ])
    await discardCodeBuddyListingSession({
      sessionId: SESSION_ID,
      cwd: wrongCwd.cwd,
      accountHomePath: wrongCwd.home,
      runAgent: async () => ''
    })
    expect(existsSync(wrongCwd.path)).toBe(true)

    const wrongId = createSessionFile([{ type: 'message', sessionId: SESSION_ID }])
    writeFileSync(
      wrongId.path,
      JSON.stringify({ type: 'message', sessionId: 'another-session', cwd: wrongId.cwd })
    )
    await discardCodeBuddyListingSession({
      sessionId: SESSION_ID,
      cwd: wrongId.cwd,
      accountHomePath: wrongId.home,
      runAgent: async () => ''
    })
    expect(existsSync(wrongId.path)).toBe(true)
  })

  it('rejects path-like session ids', async () => {
    const { path, home, cwd } = createSessionFile((cwd) => [
      { type: 'message', sessionId: SESSION_ID, cwd }
    ])
    await discardCodeBuddyListingSession({
      sessionId: `../private-project/${SESSION_ID}`,
      cwd,
      accountHomePath: home,
      runAgent: async () => ''
    })
    expect(existsSync(path)).toBe(true)
  })
})
