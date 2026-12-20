import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildWslCodexSessionBridgeShellCommand } from './wsl-codex-session-bridge-script'

describe.skipIf(process.platform === 'win32')('WSL Codex session bridge script', () => {
  let root: string | undefined

  afterEach(() => {
    if (root) {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('links and marks plain and compressed rollouts but not other files', () => {
    root = mkdtempSync(join(tmpdir(), 'wsl-codex-bridge-'))
    const systemSessionsRoot = join(root, 'system')
    const managedSessionsRoot = join(root, 'managed')
    const indexPendingRoot = join(root, 'pending')
    const day = join(systemSessionsRoot, '2026', '01', '02')
    mkdirSync(day, { recursive: true })
    for (const name of ['rollout-1.jsonl', 'rollout-2.jsonl.zst', 'ignore.txt']) {
      writeFileSync(join(day, name), name)
    }

    const output = execFileSync(
      'bash',
      [
        '-c',
        buildWslCodexSessionBridgeShellCommand({
          managedSessionsRoot,
          systemSessionsRoot,
          indexPendingRoot
        })
      ],
      { encoding: 'utf8' }
    )

    const managedDay = join(managedSessionsRoot, '2026', '01', '02')
    expect(readdirSync(managedDay).sort()).toEqual(['rollout-1.jsonl', 'rollout-2.jsonl.zst'])
    expect(readdirSync(indexPendingRoot).sort()).toEqual(['rollout-1.jsonl', 'rollout-2.jsonl.zst'])
    expect(output.split('\n').slice(0, 2).sort()).toEqual([
      'rollout-1.jsonl',
      'rollout-2.jsonl.zst'
    ])
  })
})
