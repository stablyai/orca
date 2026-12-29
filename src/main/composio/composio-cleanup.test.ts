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

  it('signs a bot listed without a project out of every project whose key is saved later', async () => {
    const cleanup = new ComposioCleanup(file)
    await cleanup.add({ botId: 'bot-a', project: null })
    const signIns = new Set(['key-a', 'key-b'])
    let requests = 0
    let failing = true
    const drain = async (key: string) => {
      requests = 0
      const api = new ComposioApi(key, async (input, init) => {
        requests += 1
        if (failing) {
          return Response.json({}, { status: 500 })
        }
        if (init?.method === 'DELETE') {
          signIns.delete(key)
          return Response.json({})
        }
        const held = String(input).includes('/connected_accounts') && signIns.has(key)
        return Response.json({
          items: held ? [{ id: 'account', toolkit: { slug: 'gmail' }, status: 'ACTIVE' }] : []
        })
      })
      await cleanup.drain(api, key, () => false)
    }

    await drain('key-a')
    expect([...signIns]).toEqual(['key-a', 'key-b'])

    failing = false
    await drain('key-a')
    expect([...signIns]).toEqual(['key-b'])

    await drain('key-a')
    expect(requests).toBe(0)

    await drain('key-b')
    expect([...signIns]).toEqual([])
  })

  // A link to itself can't be read, even by root, yet a rename would replace it.
  it.skipIf(process.platform === 'win32')('leaves a list it cannot read in place', async () => {
    symlinkSync(file, file)

    await new ComposioCleanup(file).add({ botId: 'bot-b', project: null })

    expect(() => readFileSync(file)).toThrow('ELOOP')
  })
})
