import type * as ProcessHost from '@orca/process-host'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { closeGajaeCodeSessionHost } from './gajae-code-session-host'

const closed: Promise<unknown>[] = vi.hoisted(() => [])

vi.mock('@orca/process-host', async (importOriginal) => {
  const actual = await importOriginal<typeof ProcessHost>()
  return {
    ...actual,
    spawnProcess: (...args: Parameters<typeof actual.spawnProcess>) => {
      const child = actual.spawnProcess(...args)
      closed.push(once(child, 'close'))
      return child
    }
  }
})

const folder = mkdtempSync(join(tmpdir(), 'orca-gjc-session-host-'))
afterAll(async () => {
  // Each command runs in the folder and outlives its answer; Windows can't remove it until they end.
  await Promise.all(closed)
  rmSync(folder, { recursive: true, force: true })
})

const OURS = { endpointGeneration: 1, endpointIncarnation: 'a'.repeat(64) }
const OTHER = { endpointGeneration: 2, endpointIncarnation: 'b'.repeat(64) }

/** Stands in for `gjc sdk session`: closes only the generation its one row names. */
const CLI = `
let input = ''
process.stdin.on('data', (chunk) => (input += chunk)).on('end', () => {
  const row = JSON.parse(process.env.TEST_ROW)
  const asked = JSON.parse(input)
  const closes = process.argv.includes('close')
  const taken = closes && row?.closes && row.endpointIncarnation === asked.endpointIncarnation
  console.log(JSON.stringify(
    !closes ? { ok: true, result: { sessions: row ? [row] : [] } }
      : taken ? { ok: true } : { ok: false, error: { code: 'endpoint_stale' } }
  ))
})`

function close(row: object | null, host: typeof OURS | undefined): Promise<void> {
  const script = join(folder, 'gjc.cjs')
  writeFileSync(script, CLI)
  const env = {
    GJC_CODING_AGENT_DIR: folder,
    TEST_ROW: JSON.stringify(row && { sessionId: 's', live: true, ...row })
  }
  return closeGajaeCodeSessionHost(
    { command: process.execPath, prefixArgs: [script], env },
    's',
    host
  )
}

it('counts a session host as ended only when GJC says its own generation is gone', async () => {
  await close({ ...OURS, closes: true }, OURS)
  await close(null, OURS)
  await close({ ...OURS, live: false }, OURS)
  // Another process took the session over; closing that one is not Orca's to do, and while it works
  // it may be running this chat's own message.
  const other = { ...OTHER, closes: true }
  await close({ ...other, activity: { state: 'idle' } }, OURS)
  await expect(close({ ...other, activity: { state: 'active' } }, OURS)).rejects.toThrow()
  await expect(close(OURS, OURS)).rejects.toThrow('endpoint_stale')
  await expect(close({}, OURS)).rejects.toThrow('endpoint_stale')
})

it('leaves a session whose host it never learned only when that session is idle', async () => {
  await close({ ...OURS, activity: { state: 'idle' } }, undefined)
  await expect(close({ ...OURS, activity: { state: 'active' } }, undefined)).rejects.toThrow()
})
