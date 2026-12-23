import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { lstat, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createClaudeChildTreeReaper } from '../claude/child-process/claude-agent-sdk-exit-proof'
import { claudeChildClosePolicy } from '../claude/child-process/claude-child-exit-proof-ladder'
import { readFreshProcessTable } from '../pty/process-retirement/pty-descendant-fresh-table'
import { DirectProviderStop } from './direct-provider-stop'
import { spawnManagedProviderProcess } from './managed-provider-process'
import { installProviderOwnershipDirectory } from './provider-ownership-journal'

vi.mock('node:fs/promises', { spy: true })
vi.mock('../pty/process-retirement/pty-descendant-fresh-table', { spy: true })

it.skipIf(process.platform === 'win32')(
  'shares one stop scan, preserves an in-flight save and starts other stops synchronously',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'provider-stop-'))
    const ownerExecutable = join(dir, 'orca-provider-exec')
    const term = vi.spyOn(DirectProviderStop.prototype, 'term')
    installProviderOwnershipDirectory(join(dir, 'owners'))
    try {
      const source = resolve(__dirname, '../../../native/provider-exec/provider-exec.c')
      execFileSync('cc', ['-std=c11', source, '-o', ownerExecutable])
      for (const mode of ['codex', 'claude', 'saving', 'stuck']) {
        const saving = mode === 'saving'
        if (saving || mode === 'stuck') {
          await mkdir(join(dir, '.oauth_refresh.lock'))
        }
        const script = `
        const fs = require('node:fs')
        process.stdin.resume()
        process.stdin.on('end', () => process.exit())
        process.stdout.write('ready')
        if (${saving}) setTimeout(() => {
          fs.writeFileSync('login', 'renewed')
          fs.rmdirSync('.oauth_refresh.lock')
        }, 300)
      `
        const batch = Array.from({ length: saving ? 1 : 30 }, (_, index) => {
          const managed = spawnManagedProviderProcess(
            { command: process.execPath, args: ['-e', script], cwd: dir },
            {
              site: 'provider-stop',
              ownerExecutable,
              policy: claudeChildClosePolicy,
              inheritedEnv: {
                HOME: dir,
                CLAUDE_CONFIG_DIR: mode === 'claude' ? String(index) : '.',
                ...(mode === 'codex' ? {} : { CLAUDE_CODE_ENTRYPOINT: 'orca' })
              }
            }
          )
          const ready = once(managed.child.stdout, 'data')
          const tree = createClaudeChildTreeReaper(managed.child, {
            site: 'provider-stop',
            supervised: true
          })
          return { ready, close: () => managed.close(tree) }
        })
        try {
          await Promise.all(batch.map(({ ready }) => ready))
          const scans = vi.mocked(readFreshProcessTable).mockClear()
          term.mockClear()
          vi.mocked(lstat).mockClear()
          const closing = batch.map(({ close }) => close())
          if (mode === 'codex') {
            expect(readFreshProcessTable).not.toHaveBeenCalled()
          }
          await Promise.resolve()
          expect(lstat).toHaveBeenCalledTimes(mode === 'codex' ? 0 : 1)
          if (mode === 'codex') {
            expect(readFreshProcessTable).toHaveBeenCalledTimes(1)
          }
          const results = await Promise.all([...closing, batch[0].close()])
          for (const result of results) {
            expect(result.root).toBe('exited')
          }
          const stop = term.mock.invocationCallOrder[0]
          expect(scans.mock.invocationCallOrder.filter((order) => order < stop)).toHaveLength(1)
          expect(scans.mock.calls.length).toBeLessThanOrEqual(3 * batch.length)
          if (saving) {
            expect(await readFile(join(dir, 'login'), 'utf8')).toBe('renewed')
          }
        } finally {
          await Promise.all(batch.map(({ close }) => close()))
        }
      }
    } finally {
      term.mockRestore()
      await rm(dir, { recursive: true, force: true })
    }
  }
)
