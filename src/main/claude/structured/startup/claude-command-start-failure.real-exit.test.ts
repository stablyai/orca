import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  openClaudeStreamJsonConnection,
  type ClaudeStreamJsonConnection
} from '../../claude-stream-json-connection'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../launch/claude-structured-launch-resolution'
import { providerStartupFailureFact } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { claudeStartupError } from './claude-structured-session-startup-exit'

const dirs: string[] = []
const connections: ClaudeStreamJsonConnection[] = []

afterEach(async () => {
  for (const connection of connections.splice(0)) {
    await connection.close()
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

// The reported case: a Command of `cc` finds the C compiler, which rejects Claude's flags and exits
// without a word on stdout. Through the real SDK and process supervisor, on every POSIX host.
describe('a start that exits under the Command setting', () => {
  it.runIf(process.platform !== 'win32')(
    'names its program and keeps the fingerprint its reset compares',
    async () => {
      const cwd = mkdtempSync(join(tmpdir(), 'claude-command-exit-'))
      dirs.push(cwd)
      const compiler = join(cwd, 'cc')
      writeFileSync(
        compiler,
        `#!/bin/sh\necho "clang: error: unknown argument: '--output-format'" >&2\nexit 1\n`,
        { mode: 0o755 }
      )
      const connection = await openClaudeStreamJsonConnection({
        pathToClaudeCodeExecutable: compiler,
        options: {
          ...CLAUDE_STRUCTURED_BASE_OPTIONS,
          sessionId: '0f4c8a52-1d43-4f8e-9b7a-2c51e9d3a6b1'
        },
        cwd,
        env: { PATH: process.env.PATH ?? '' }
      })
      connections.push(connection)
      const exited = await connection.exited
      const fingerprint = 'k3y-Id.Ab3-dE4_fG5hI6jK7lM8nO'
      const start = (configuredProgram?: string) =>
        claudeStartupError(exited, {
          launch: {
            pathToClaudeCodeExecutable: compiler,
            ...(configuredProgram ? { configuredProgram, commandFingerprint: fingerprint } : {}),
            prefixArgs: []
          },
          published: false,
          connection
        })
      const fact = providerStartupFailureFact(await start('cc'))
      expect(fact).toMatchObject({
        kind: 'agentCommandNotRunnable',
        commandFingerprint: fingerprint
      })
      expect(fact.detail?.text).toContain("'cc' exited: clang: error: unknown argument")
      // The same exit from the stock CLI stays Claude's own start failure.
      expect(providerStartupFailureFact(await start()).kind).toBe('providerStartFailed')
    }
  )
})
