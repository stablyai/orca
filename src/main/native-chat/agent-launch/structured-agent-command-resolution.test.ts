import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveStructuredAgentCommand } from './structured-agent-command-resolution'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function pathWith(...programs: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'agent-command-'))
  dirs.push(dir)
  for (const program of programs) {
    const file = join(dir, program)
    writeFileSync(file, '#!/bin/sh\nexit 0\n')
    chmodSync(file, 0o755)
  }
  return dir
}

describe.runIf(process.platform !== 'win32')('resolveStructuredAgentCommand', () => {
  it('marks a Command that names another program as custom, so its start failure can name it', () => {
    const pathEnv = pathWith('cc', 'claude')
    expect(
      resolveStructuredAgentCommand(
        'claude',
        { agentCmdOverrides: { claude: ' cc ' } },
        { pathEnv }
      )
    ).toEqual({ command: join(pathEnv, 'cc'), prefixArgs: [], customCommand: 'cc' })
  })

  it('treats a Command of the stock name as the stock CLI', () => {
    const pathEnv = pathWith('claude')
    expect(
      resolveStructuredAgentCommand(
        'claude',
        { agentCmdOverrides: { claude: 'claude' } },
        { pathEnv }
      )
    ).toEqual({ command: join(pathEnv, 'claude'), prefixArgs: [] })
  })
})
