import { once } from 'node:events'
import { lstat, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { it, expect } from 'vitest'
import Database from '../../sqlite/sync-database'
import { readPendingSwapManifest } from './database/journal-domain-vacuum-manifest'
import {
  JOURNAL_COMPACTION_V1_DONE,
  JOURNAL_PENDING_COMPACT_FILE
} from './database/journal-domain-vacuum-paths'
import {
  createJournalVacuumRun,
  listPendingJournalVacuumRuns,
  publishJournalVacuumRun,
  removeJournalVacuumRun
} from './database/journal-vacuum-artifacts'
import { journalVacuumWorkerSource } from './database/journal-vacuum-worker-source'
import { runBackgroundJournalVacuumWorker } from './journal-vacuum-worker-runner'

async function sourceRevision(sourcePath: string) {
  const { dev, ino, size, mtimeNs, ctimeNs } = await lstat(sourcePath, { bigint: true })
  return {
    dev: dev.toString(),
    ino: ino.toString(),
    size: size.toString(),
    mtimeNs: mtimeNs.toString(),
    ctimeNs: ctimeNs.toString()
  }
}

async function withSource(
  bytes: number,
  run: (args: Parameters<typeof runBackgroundJournalVacuumWorker>[0], root: string) => Promise<void>
): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), 'orca-journal-copy-'))
  try {
    const sourcePath = join(folder, 'journal.db')
    const db = new Database(sourcePath)
    try {
      db.exec(`
        PRAGMA auto_vacuum = INCREMENTAL;
        PRAGMA user_version = 2;
        CREATE TABLE journal_items (value BLOB);
        CREATE TABLE agent_session_records (value TEXT);
        CREATE TABLE journal_chat_state (value TEXT);
        CREATE TABLE journal_events (value TEXT);
        CREATE TABLE agent_session_store_meta (key TEXT PRIMARY KEY, value TEXT);
      `)
      db.prepare('INSERT INTO journal_items VALUES (zeroblob(?))').run(bytes)
      db.exec('PRAGMA journal_mode = WAL')
    } finally {
      db.close()
    }
    const expectedStatRevision = await sourceRevision(sourcePath)
    await run(
      {
        sourcePath,
        expectedStatRevision,
        doneStamp: 'proof',
        program: process.env.ORCA_VACUUM_PROOF_RUNTIME,
        signal: new AbortController().signal
      },
      join(folder, '.journal-domain-compaction')
    )
    expect(await sourceRevision(sourcePath)).toEqual(expectedStatRevision)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

it.skipIf(process.platform === 'win32')(
  'hands off only a private verified copy and removes a lost reply',
  async () => {
    await withSource(16, async (args, root) => {
      const outcome = await runBackgroundJournalVacuumWorker(args)
      expect(outcome).toMatchObject({ status: 'done' })
      if (outcome.status !== 'done') {
        throw new Error('No verified copy')
      }
      try {
        expect((await stat(outcome.run.directory)).mode & 0o077).toBe(0)
        expect((await stat(outcome.run.compactPath)).mode & 0o077).toBe(0)
        const db = new Database(outcome.run.compactPath, { readonly: true })
        try {
          expect(
            db
              .prepare('SELECT value FROM agent_session_store_meta WHERE key = ?')
              .get(JOURNAL_COMPACTION_V1_DONE)?.value
          ).toBe('proof')
        } finally {
          db.close()
        }
      } finally {
        await removeJournalVacuumRun(outcome.run)
      }
      const noReply = join(dirname(args.sourcePath), 'no-reply')
      await writeFile(noReply, "#!/bin/sh\ncat >/dev/null\nprintf '{'\n", { mode: 0o700 })
      await expect(runBackgroundJournalVacuumWorker({ ...args, program: noReply })).rejects.toThrow(
        SyntaxError
      )
      expect(await readdir(root)).toEqual([])
    })
  }
)

it.skipIf(process.platform === 'win32')(
  'writes only private generations and preserves the canonical WAL database through cleanup',
  async () => {
    await withSource(16, async (args, root) => {
      const profile = dirname(args.sourcePath)
      const baseline = await readFile(args.sourcePath)
      const unrelatedPath = join(profile, 'unrelated')
      await writeFile(unrelatedPath, 'keep')
      const outcome = await runBackgroundJournalVacuumWorker(args)
      if (outcome.status !== 'done') {
        throw new Error('No verified copy')
      }
      const { run, compactSize, changeCounter, logicalRevision } = outcome
      await publishJournalVacuumRun(run, {
        version: 1,
        compactFile: JOURNAL_PENDING_COMPACT_FILE,
        compactSize,
        beforeBytes: baseline.length,
        doneStamp: args.doneStamp,
        fileRevision: { ...args.expectedStatRevision, changeCounter },
        logicalRevision
      })
      const successor = await createJournalVacuumRun(args.sourcePath)
      const producer = 2_147_483_646
      await writeFile(join(successor.directory, `copy-${producer}`), '')
      await writeFile(successor.compactPath, 'partial')

      expect(await readPendingSwapManifest(run.compactPath)).toMatchObject({ compactSize })
      expect((await readdir(profile)).sort()).toEqual([
        '.journal-domain-compaction',
        'journal.db',
        'unrelated'
      ])
      expect(await readFile(args.sourcePath)).toEqual(baseline)
      await removeJournalVacuumRun(run)
      await removeJournalVacuumRun(run)
      const now = (await stat(successor.directory)).mtimeMs + 25 * 60 * 60_000
      await listPendingJournalVacuumRuns(args.sourcePath, { now, reap: true, isDead: () => false })
      expect(await readFile(successor.compactPath, 'utf8')).toBe('partial')
      await listPendingJournalVacuumRuns(args.sourcePath, {
        now,
        reap: true,
        isDead: (pid) => pid === producer
      })
      expect(await readdir(root)).toEqual([])
      expect(await readFile(args.sourcePath)).toEqual(baseline)
      expect(await readFile(unrelatedPath, 'utf8')).toBe('keep')
      expect((await readdir(profile)).sort()).toEqual([
        '.journal-domain-compaction',
        'journal.db',
        'unrelated'
      ])
    })
  }
)

it.skipIf(process.platform === 'win32')(
  'aborts a child during VACUUM and removes the partial copy',
  async () => {
    await withSource(128 * 1024 * 1024, async (args, root) => {
      const stop = new AbortController()
      const copy = runBackgroundJournalVacuumWorker({ ...args, signal: stop.signal })
      const partial = async () => {
        const [run] = await readdir(root).catch(() => [])
        if (!run) {
          return false
        }
        const file = await stat(join(root, run, JOURNAL_PENDING_COMPACT_FILE)).catch(
          () => undefined
        )
        if (file && file.size > 0 && file.size < Number(args.expectedStatRevision.size)) {
          expect(file.mode & 0o077).toBe(0)
          return true
        }
        return false
      }
      try {
        await expect.poll(partial, { interval: 2, timeout: 8000 }).toBe(true)
      } finally {
        stop.abort()
        await expect(copy).resolves.toEqual({ status: 'aborted' })
      }
      expect(await readdir(root)).toEqual([])
    })
  },
  15_000
)

async function stopBlockedProofChild(pid: number, marker: string): Promise<void> {
  const command = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')
  if (command.includes(marker)) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) {
        throw error
      }
    }
  }
}

it.skipIf(process.platform !== 'linux')(
  'the copy watchdog stops a blocked child after parent death',
  async () => {
    await withSource(16, async (args, root) => {
      const run = await mkdtemp(join(dirname(root), 'watchdog-'))
      const entered = join(run, 'entered')
      const copySource = journalVacuumWorkerSource.replace(
        "source.prepare('VACUUM INTO ?').run(compactPath);",
        `require('node:fs').writeFileSync(${JSON.stringify(entered)}, String(process.pid));
       Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
       source.prepare('VACUUM INTO ?').run(compactPath);`
      )
      const parent = spawnProcess({
        program: process.execPath,
        args: [
          '-e',
          `
          const { spawn } = require('node:child_process');
          const { readFileSync } = require('node:fs');
          const { program, copySource, ...config } = JSON.parse(readFileSync(0, 'utf8'));
          const child = spawn(program, ['-e', copySource], {
            env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
          });
          child.stdin.end(JSON.stringify({ ...config, parentPid: process.pid }));
          process.stdout.write(String(child.pid) + '\\n');
        `
        ]
      })
      const exited = once(parent, 'close')
      parent.stdin!.end(
        JSON.stringify({
          ...args,
          program: args.program ?? process.execPath,
          copySource,
          compactPath: join(run, 'copy.db'),
          expectedSchemaVersion: 2,
          doneKey: JOURNAL_COMPACTION_V1_DONE
        })
      )
      let pid: number | undefined
      try {
        const [chunk] = await once(parent.stdout!, 'data', { signal: AbortSignal.timeout(5000) })
        pid = Number(String(chunk).trim())
        expect(Number.isSafeInteger(pid) && pid > 0).toBe(true)
        await expect
          .poll(() => readFile(entered, 'utf8').catch(() => undefined), {
            timeout: 5000
          })
          .toBe(String(pid))
        parent.kill('SIGKILL')
        await exited
        await expect
          .poll(
            async () => {
              const status = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => undefined)
              return !status || /^\d+ \(.+\) Z /.test(status)
            },
            { timeout: 3000 }
          )
          .toBe(true)
        pid = undefined
      } finally {
        if (parent.exitCode === null && parent.signalCode === null) {
          parent.kill('SIGKILL')
        }
        await exited
        if (pid && Number.isSafeInteger(pid) && pid > 0) {
          await stopBlockedProofChild(pid, entered)
        }
      }
    })
  },
  12_000
)
