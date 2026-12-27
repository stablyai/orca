import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ComposioApi } from './composio-api'
import { ComposioCleanup } from './composio-cleanup'

describe('ComposioCleanup', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-composio-cleanup-'))
    file = join(dir, 'composio-pending-cleanup.json')
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('keeps a corrupt list aside and still records the next deleted bot', async () => {
    const truncated = '{"bots":[{"botId":"bot-a","project":"project-a"'
    writeFileSync(file, truncated)

    await new ComposioCleanup(file).add({ botId: 'bot-b', project: null })

    expect(readFileSync(file, 'utf8')).toBe('{"bots":[{"botId":"bot-b","project":null}]}\n')
    const aside = readdirSync(dir).filter((name) => name.includes('.corrupt-'))
    expect(aside.map((name) => readFileSync(join(dir, name), 'utf8'))).toEqual([truncated])
  })

  it('keeps every bot when two are deleted at once', async () => {
    const cleanup = new ComposioCleanup(file)

    await Promise.all([
      cleanup.add({ botId: 'bot-a', project: null }),
      cleanup.add({ botId: 'bot-b', project: null })
    ])

    const listed = (await cleanup.pending()).map((entry) => entry.botId)
    expect(listed.toSorted()).toEqual(['bot-a', 'bot-b'])
  })

  it('keeps a bot deleted with an unreadable key until a key of its project cleans it up', async () => {
    const cleanup = new ComposioCleanup(file)
    await cleanup.addUnreadable('bot-a', 'session-old')
    await cleanup.addUnreadable('bot-b', null)
    const listed = async () => (await cleanup.pending()).map((entry) => entry.botId)
    const signIns = new Set(['bot-b'])
    const apiOf = (key: string, reaches: boolean) =>
      new ComposioApi(key, async (input, init) => {
        const url = new URL(String(input))
        if (url.pathname.includes('/session/')) {
          return Response.json({}, { status: reaches ? 200 : 404 })
        }
        if (init?.method === 'DELETE') {
          signIns.clear()
          return Response.json({})
        }
        const held =
          reaches &&
          url.pathname.endsWith('/connected_accounts') &&
          url.searchParams.get('user_ids') === 'orca-bot-bot-b' &&
          signIns.has('bot-b')
        return Response.json({
          items: held ? [{ id: 'account-b', toolkit: { slug: 'gmail' }, status: 'ACTIVE' }] : []
        })
      })

    await cleanup.drain(apiOf('other-project', false), 'other-project', () => false)
    expect(await listed()).toEqual(['bot-a', 'bot-b'])

    await cleanup.drain(apiOf('own-project', true), 'own-project', () => false)
    expect(await listed()).toEqual([])
    expect([...signIns]).toEqual([])
  })

  // A link to itself can't be read, even by root, yet a rename would replace it.
  it.skipIf(process.platform === 'win32')('leaves a list it cannot read in place', async () => {
    symlinkSync(file, file)

    await new ComposioCleanup(file).add({ botId: 'bot-b', project: null })

    expect(() => readFileSync(file)).toThrow('ELOOP')
  })
})
