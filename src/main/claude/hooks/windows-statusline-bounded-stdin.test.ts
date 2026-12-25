import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { WINDOWS_CLAUDE_STATUSLINE_STDIN_READER_SCRIPT } from './windows-statusline-stdin-reader'

let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-statusline-read-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

async function readPayload(input: string, closeStdin: boolean): Promise<string | null> {
  const readerPath = join(dir, 'claude-statusline-read.cjs')
  const payloadPath = join(dir, 'payload.tmp')
  writeFileSync(readerPath, WINDOWS_CLAUDE_STATUSLINE_STDIN_READER_SCRIPT)
  const child = spawn(process.execPath, [readerPath, payloadPath], {
    stdio: ['pipe', 'ignore', 'ignore'],
    windowsHide: true
  })
  const exited = new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('exit', resolve)
  })
  child.stdin.write(input)
  if (closeStdin) {
    child.stdin.end()
  }
  await exited
  return existsSync(payloadPath) ? readFileSync(payloadPath, 'utf8') : null
}

it('hands over a completed payload', async () => {
  expect(await readPayload('{"rate_limits":{"name":"é"}}', true)).toBe(
    '{"rate_limits":{"name":"é"}}'
  )
})

it('exits without a payload when stdin is abandoned open', async () => {
  expect(await readPayload('{"rate_limits":', false)).toBeNull()
})
