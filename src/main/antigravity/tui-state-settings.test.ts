import { execFile } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_TUI_CONVERSATION_EVENT } from '../../shared/agent-hook-listener/providers/antigravity/antigravity-event-rules'
import {
  applyManagedAntigravityTuiState,
  getAntigravityTuiStatePosixCommand,
  getAntigravityTuiStateScript,
  isManagedAntigravityTuiStateCommand,
  removeManagedAntigravityTuiState
} from './tui-state-settings'

const execFileAsync = promisify(execFile)

describe('Antigravity TUI state settings', () => {
  it('prefers title, falls back to stacked statusLine, respects user ownership and opt-out, and cleanly removes', () => {
    const command = getAntigravityTuiStatePosixCommand(
      '/Users/dev/.orca/agent-hooks/antigravity-tui-state.sh'
    )
    expect(isManagedAntigravityTuiStateCommand(command)).toBe(true)

    const fresh = applyManagedAntigravityTuiState({}, command)
    expect(fresh).toEqual({
      config: { title: { type: 'command', command } },
      changed: true,
      installed: true
    })
    expect(applyManagedAntigravityTuiState(fresh.config, command).changed).toBe(false)

    const userTitle = { title: { type: 'command', command: '~/my-title.sh' } }
    const fallback = applyManagedAntigravityTuiState(userTitle, command)
    expect(fallback.config).toEqual({
      ...userTitle,
      statusLine: { type: 'command', command, stack_with_default: true }
    })

    const bothUser = { ...userTitle, statusLine: { type: 'command', command: '~/my-status.sh' } }
    expect(applyManagedAntigravityTuiState(bothUser, command)).toEqual({
      config: bothUser,
      changed: false,
      installed: false
    })
    expect(applyManagedAntigravityTuiState({}, command, { optedOut: true }).installed).toBe(false)
    expect(removeManagedAntigravityTuiState(fallback.config)).toEqual({
      config: userTitle,
      changed: true
    })
    expect(removeManagedAntigravityTuiState(bothUser)).toEqual({ config: bothUser, changed: false })
  })

  it.skipIf(process.platform === 'win32')(
    'POSIX callback stays silent, ignores 404 for dedupe, filters non-idle ticks, deduplicates unchanged IDs, and posts /resume switches',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-agy-tui-script-'))
      const received: URLSearchParams[] = []
      let statusCode = 404
      const server = createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (c) => chunks.push(c))
        req.on('end', () => {
          received.push(new URLSearchParams(Buffer.concat(chunks).toString('utf8')))
          res.writeHead(statusCode).end()
        })
      })
      try {
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
        const addr = server.address()
        if (!addr || typeof addr !== 'object') {
          throw new Error('Failed to bind test hook server')
        }
        const endpointPath = join(dir, 'endpoint.sh')
        writeFileSync(
          endpointPath,
          `ORCA_AGENT_HOOK_PORT=${addr.port}\nORCA_AGENT_HOOK_TOKEN=tok\n`
        )
        const scriptPath = join(dir, 'antigravity-tui-state.sh')
        writeFileSync(scriptPath, getAntigravityTuiStateScript('posix'))
        chmodSync(scriptPath, 0o755)
        const env = {
          ...process.env,
          ORCA_PANE_KEY: 'tab-1:11111111-1111-4111-8111-111111111111',
          ORCA_TAB_ID: 'tab-1',
          ORCA_WORKTREE_ID: 'wt-1',
          ORCA_AGENT_HOOK_ENV: 'production',
          ORCA_AGENT_HOOK_VERSION: '1',
          ORCA_AGENT_HOOK_ENDPOINT: endpointPath,
          ORCA_HOOK_AGENT_PID: String(process.pid)
        }
        const send = async (agent_state: string, conversation_id: string) => {
          const child = execFileAsync('/bin/sh', [scriptPath], { env })
          child.child.stdin?.end(JSON.stringify({ agent_state, conversation_id }))
          expect((await child).stdout).toBe('')
        }
        const convA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
        const convB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
        const payload = (i: number) => JSON.parse(received[i]?.get('payload') ?? '{}')
        await send('working', convA)
        await send('idle', '')
        expect(received).toHaveLength(0)

        await send('idle', convA)
        expect(received).toHaveLength(1)
        expect(payload(0)).toEqual({ conversation_id: convA, agent_state: 'idle' })

        statusCode = 204
        await send('idle', convA)
        await send('working', convB)
        await send('idle', '')
        await send('idle', convA)
        expect(received).toHaveLength(2)
        expect(received[1]?.get('hook_event_name')).toBe(ANTIGRAVITY_TUI_CONVERSATION_EVENT)
        expect(payload(1)).toEqual({ conversation_id: convA, agent_state: 'idle' })

        await send('idle', convB)
        expect(received).toHaveLength(3)
        expect(payload(2)).toEqual({ conversation_id: convB, agent_state: 'idle' })
      } finally {
        await new Promise<void>((r) => server.close(() => r()))
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )
})
