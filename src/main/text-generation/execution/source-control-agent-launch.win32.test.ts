import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { spawnSourceControlAgent } from './source-control-agent-launch'
import { killSourceControlAgentProcess } from './source-control-agent-termination'
import { runLocalSourceControlPlan } from './source-control-local-process'

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return errnoCodeOrUnknown(error) === 'EPERM'
  }
}

async function waitForPidExit(pid: number): Promise<void> {
  await vi.waitFor(() => expect(isPidAlive(pid)).toBe(false), { timeout: 4_000 })
}

function forceKillPid(pid: number | undefined): void {
  if (!pid || !isPidAlive(pid)) {
    return
  }
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    // Already exited.
  }
}

function parseGrandchildPayload(raw: string): { grandchildPid: number; payload: string } {
  const value: unknown = JSON.parse(raw)
  if (
    typeof value !== 'object' ||
    value === null ||
    !('grandchildPid' in value) ||
    typeof value.grandchildPid !== 'number' ||
    !('payload' in value) ||
    typeof value.payload !== 'string'
  ) {
    throw new Error(`Unexpected child payload: ${raw}`)
  }
  return { grandchildPid: value.grandchildPid, payload: value.payload }
}

// Detached grandchild with stdio:'ignore' does not exit on parent EOF and pins cwd until killed.
const GRANDCHILD_SCRIPT = `
const fs = require('node:fs');
fs.writeFileSync(process.argv[2], String(process.pid));
setInterval(() => {}, 60_000);
`

const PARENT_SPAWN_GRANDCHILD_SCRIPT = `
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const grandchildScript = process.argv[2];
const readyFile = process.argv[3];
const child = spawn(process.execPath, [grandchildScript, readyFile], {
  cwd: process.cwd(),
  detached: true,
  stdio: 'ignore',
  windowsHide: true
});
child.unref();
const deadline = Date.now() + 8000;
const poll = () => {
  if (fs.existsSync(readyFile)) {
    process.stdout.write(JSON.stringify({ grandchildPid: child.pid, payload: 'slug-result' }) + '\\n', () => {
      process.exit(0);
    });
    return;
  }
  if (Date.now() > deadline) {
    process.exit(1);
    return;
  }
  setTimeout(poll, 25);
};
poll();
`

// Spawns an intermediate helper that launches a detached grandchild and exits while root stays alive,
// severing the parent-PID chain so PID-tree walking alone misses the orphaned grandchild.
const ROOT_WITH_ORPHANED_GRANDCHILD_SCRIPT = `
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const helperScript = process.argv[2];
const grandchildScript = process.argv[3];
const readyFile = process.argv[4];
const helper = spawn(process.execPath, [helperScript, grandchildScript, readyFile], {
  cwd: process.cwd(),
  stdio: ['ignore', 'pipe', 'ignore'],
  windowsHide: true
});
let out = '';
helper.stdout.on('data', (chunk) => { out += chunk.toString('utf8'); });
helper.once('close', () => {
  if (fs.existsSync(readyFile) && out.trim()) {
    process.stdout.write(out.trim() + '\\n');
  }
});
setInterval(() => {}, 60_000);
`

describe.runIf(process.platform === 'win32')(
  'Windows Job Object containment for one-shot agents',
  () => {
    it('terminates detached grandchildren holding the cwd on normal exit while preserving stdout', async () => {
      const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-sc-job-exit-')))
      const heldDir = join(scratch, 'worktree')
      const grandchildScript = join(scratch, 'grandchild.cjs')
      const parentScript = join(scratch, 'parent.cjs')
      const readyFile = join(scratch, 'ready.pid')
      await mkdir(heldDir, { recursive: true })
      await writeFile(grandchildScript, GRANDCHILD_SCRIPT)
      await writeFile(parentScript, PARENT_SPAWN_GRANDCHILD_SCRIPT)

      let grandchildPid: number | undefined
      let childPid: number | undefined
      try {
        const child = spawnSourceControlAgent({
          binary: process.execPath,
          args: [parentScript, grandchildScript, readyFile],
          cwd: heldDir,
          stdinMode: 'ignore',
          useCwdForNative: true
        })
        childPid = child.pid
        let stdout = ''
        child.stdout?.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf8')
        })
        const exitCode = await new Promise<number | null>((resolve, reject) => {
          child.once('error', reject)
          child.once('close', (code) => resolve(code))
        })

        expect(exitCode).toBe(0)
        const parsed = parseGrandchildPayload(stdout.trim())
        grandchildPid = parsed.grandchildPid
        expect(parsed.payload).toBe('slug-result')
        expect(grandchildPid).toBeGreaterThan(0)
        await waitForPidExit(grandchildPid)

        // Windows frees an exited process's CWD a moment later; a live grandchild outlasts the retries.
        await rm(heldDir, { recursive: true, maxRetries: 10, retryDelay: 50 })
      } finally {
        forceKillPid(grandchildPid)
        forceKillPid(childPid)
        await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(
          () => undefined
        )
      }
    })

    it('terminates orphaned grandchildren whose intermediate parent already exited when killed', async () => {
      const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-sc-job-kill-')))
      const heldDir = join(scratch, 'worktree')
      const grandchildScript = join(scratch, 'grandchild.cjs')
      const helperScript = join(scratch, 'helper.cjs')
      const rootScript = join(scratch, 'root.cjs')
      const readyFile = join(scratch, 'ready.pid')
      await mkdir(heldDir, { recursive: true })
      await writeFile(grandchildScript, GRANDCHILD_SCRIPT)
      await writeFile(helperScript, PARENT_SPAWN_GRANDCHILD_SCRIPT)
      await writeFile(rootScript, ROOT_WITH_ORPHANED_GRANDCHILD_SCRIPT)

      let grandchildPid: number | undefined
      let rootPid: number | undefined
      try {
        const child = spawnSourceControlAgent({
          binary: process.execPath,
          args: [rootScript, helperScript, grandchildScript, readyFile],
          cwd: heldDir,
          stdinMode: 'ignore',
          useCwdForNative: true
        })
        rootPid = child.pid
        const parsed = await new Promise<{ grandchildPid: number; payload: string }>(
          (resolve, reject) => {
            let stdout = ''
            const timer = setTimeout(
              () => reject(new Error('Timed out waiting for grandchild')),
              10_000
            )
            child.once('error', (error) => {
              clearTimeout(timer)
              reject(error)
            })
            child.stdout?.on('data', (chunk: Buffer) => {
              stdout += chunk.toString('utf8')
              const newline = stdout.indexOf('\n')
              if (newline !== -1) {
                clearTimeout(timer)
                resolve(parseGrandchildPayload(stdout.slice(0, newline)))
              }
            })
          }
        )
        grandchildPid = parsed.grandchildPid
        expect(isPidAlive(grandchildPid)).toBe(true)

        const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
        await killSourceControlAgentProcess(child)
        await closed

        await waitForPidExit(grandchildPid)
        await rm(heldDir, { recursive: true, maxRetries: 10, retryDelay: 50 })
      } finally {
        forceKillPid(grandchildPid)
        forceKillPid(rootPid)
        await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(
          () => undefined
        )
      }
    })

    it('leaves a detached grandchild running when the run may start a lasting process', async () => {
      const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-sc-job-lasting-')))
      const grandchildScript = join(scratch, 'grandchild.cjs')
      const parentScript = join(scratch, 'parent.cjs')
      await writeFile(grandchildScript, GRANDCHILD_SCRIPT)
      await writeFile(parentScript, PARENT_SPAWN_GRANDCHILD_SCRIPT)

      let grandchildPid: number | undefined
      let childPid: number | undefined
      try {
        const child = spawnSourceControlAgent({
          binary: process.execPath,
          args: [parentScript, grandchildScript, join(scratch, 'ready.pid')],
          cwd: scratch,
          stdinMode: 'ignore',
          useCwdForNative: true,
          mayStartLastingProcess: true
        })
        childPid = child.pid
        let stdout = ''
        child.stdout?.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf8')
        })
        const exitCode = await new Promise<number | null>((resolve, reject) => {
          child.once('error', reject)
          child.once('close', (code) => resolve(code))
        })

        expect(exitCode).toBe(0)
        grandchildPid = parseGrandchildPayload(stdout.trim()).grandchildPid
        expect(isPidAlive(grandchildPid)).toBe(true)
      } finally {
        forceKillPid(grandchildPid)
        forceKillPid(childPid)
        await rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(
          () => undefined
        )
      }
    })

    it('maps synchronous suspended-spawn ENOENT to agentBinaryNotFound in runLocalSourceControlPlan', async () => {
      const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-sc-job-enoent-')))
      try {
        const missingBinary = join(scratch, 'definitely-missing-agent-binary.exe')
        const execution = runLocalSourceControlPlan({
          plan: {
            binary: missingBinary,
            args: [],
            label: 'Demo Agent',
            stdinPayload: null
          },
          cwd: scratch,
          env: process.env,
          operation: 'branch-name',
          spawnAgent: spawnSourceControlAgent,
          timeoutMs: 5_000
        })
        const result = await execution.result
        await execution.processClosed
        expect(result.success).toBe(false)
        if (!result.success) {
          expect(result.errorCode).toBe('agentBinaryNotFound')
        }
      } finally {
        await rm(scratch, { recursive: true, force: true })
      }
    })
  }
)
