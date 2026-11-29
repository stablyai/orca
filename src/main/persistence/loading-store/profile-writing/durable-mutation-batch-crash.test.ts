import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ProfileStateSqliteAuthority } from '../../profile-state/profile-state-sqlite-authority'
import {
  emptyTerminalSessionProfile,
  FIXTURE_GIT_WORKTREE_ID as WT
} from '../../terminal-topology/testing/terminal-topology-profile-fixture'

const COMMANDS = 50
const WRITE_DELAY_MS = 40
const child = join(import.meta.dirname, 'durable-mutation-crash-child-fixture.ts')
const tsxCli = createRequire(import.meta.url).resolve('tsx/cli')
const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function seededDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'orca-mutation-batch-crash-'))
  directories.push(directory)
  const authority = new ProfileStateSqliteAuthority(join(directory, 'profile-state.db'), 'topology')
  authority.writeSerializedState(Buffer.from(emptyTerminalSessionProfile()))
  authority.close()
  return directory
}

function onDisk(directory: string): string[] {
  const reader = new ProfileStateSqliteAuthority(join(directory, 'profile-state.db'), 'topology')
  try {
    const state = JSON.parse(reader.readSerializedState() ?? '{}')
    return (state.workspaceSession?.browserTabsByWorktree?.[WT] ?? []).map(
      (tab: { id: string }) => tab.id
    )
  } finally {
    reader.close()
  }
}

/** Runs the child and SIGKILLs it `delayMs` after it acknowledges command `afterAck` (-1: after ready). */
function crashAfter(
  directory: string,
  afterAck: number,
  delayMs: number
): Promise<{ acked: number[] }> {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ORCA_LAYOUT_OWNER: 'main', ORCA_LAYOUT_OWNER_RESOLVED: 'main' }
    const proc = spawn(
      process.execPath,
      [tsxCli, child, directory, String(COMMANDS), String(WRITE_DELAY_MS)],
      {
        env,
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
    const acked: number[] = []
    let stderr = ''
    let buffered = ''
    let killing = false
    const kill = () => {
      if (killing) {
        return
      }
      killing = true
      setTimeout(() => proc.kill('SIGKILL'), delayMs)
    }
    proc.stderr.on('data', (chunk) => (stderr += chunk))
    proc.stdout.on('data', (chunk) => {
      buffered += chunk
      const lines = buffered.split('\n')
      buffered = lines.pop() ?? ''
      for (const line of lines) {
        const [word, index] = line.split(' ')
        if (word === 'ack') {
          acked.push(Number(index))
          if (Number(index) === afterAck) {
            kill()
          }
        } else if (word === 'ready' && afterAck === -1) {
          kill()
        } else if (word === 'done') {
          kill()
        }
      }
    })
    proc.on('exit', (code, signal) => {
      if (signal === 'SIGKILL') {
        resolve({ acked })
      } else {
        reject(new Error(`child exited ${code}: ${stderr}`))
      }
    })
  })
}

describe('a crash in the middle of batched durable mutations', () => {
  // Command 0 writes alone; the other 49 queue behind it and share the next write.
  it.each([
    { afterAck: -1, delayMs: 0 },
    { afterAck: -1, delayMs: WRITE_DELAY_MS / 2 },
    { afterAck: 0, delayMs: 0 },
    { afterAck: 0, delayMs: WRITE_DELAY_MS / 2 },
    { afterAck: 0, delayMs: WRITE_DELAY_MS + 5 },
    { afterAck: 0, delayMs: WRITE_DELAY_MS * 3 },
    { afterAck: 1, delayMs: 0 }
  ])(
    'relaunch sees a prefix holding every acknowledged command (kill $delayMs ms after ack $afterAck)',
    async ({ afterAck, delayMs }) => {
      const directory = seededDirectory()
      const { acked } = await crashAfter(directory, afterAck, delayMs)
      const durable = onDisk(directory)

      const prefix = Array.from({ length: durable.length }, (_, index) => `tab-${index}`)
      expect(durable).toEqual(prefix)
      for (const index of acked) {
        expect(durable).toContain(`tab-${index}`)
      }
    },
    60_000
  )
})
