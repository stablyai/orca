import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detectLocalManagedAgentCliPresence } from './local-agent-cli-presence'

const directories: string[] = []
let previousFnmDir: string | undefined

function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kairo-hook-presence-'))
  directories.push(dir)
  return dir
}

function writeExecutable(path: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, '#!/bin/sh\nexit 0\n')
  chmodSync(path, 0o755)
}

beforeEach(() => {
  previousFnmDir = process.env.FNM_DIR
  delete process.env.FNM_DIR
})

afterEach(() => {
  if (previousFnmDir === undefined) {
    delete process.env.FNM_DIR
  } else {
    process.env.FNM_DIR = previousFnmDir
  }
  for (const dir of directories.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('managed agent CLI presence', () => {
  it('uses the same fnm install-dir fallback as agent discovery when PATH misses Codex', async () => {
    const home = tempHome()
    const codex = join(home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin', 'codex')
    writeExecutable(codex)

    const presence = await detectLocalManagedAgentCliPresence(
      [{ agent: 'codex', tuiAgent: 'codex', executableCandidates: ['codex'] }],
      null,
      { pathEnv: '/usr/local/bin:/usr/bin:/bin', homeDir: home, platform: 'linux' }
    )

    expect(presence.codex).toEqual({ state: 'found', executablePath: codex })
  })

  it('reports missing when neither PATH nor install dirs contain the CLI', async () => {
    const home = tempHome()
    const presence = await detectLocalManagedAgentCliPresence(
      [{ agent: 'codex', tuiAgent: 'codex', executableCandidates: ['codex'] }],
      null,
      { pathEnv: '/usr/local/bin:/usr/bin:/bin', homeDir: home, platform: 'linux' }
    )

    expect(presence.codex).toEqual({ state: 'missing' })
  })
})
