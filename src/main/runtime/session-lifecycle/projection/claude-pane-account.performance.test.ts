import type * as Fs from 'node:fs'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { ClaudeAccountService } from '../../../claude-accounts/service'
import { claudeStateFile } from '../../../claude-accounts/sign-in/claude-account-folder'
import {
  makeMockRuntime,
  makePty,
  PANE_KEY
} from '../../terminal/recovery/terminal-usage-limit.test-fixture'
import { createClaudeAutomaticTerminalAdapter } from './automatic-terminal-adapters'

const io = vi.hoisted(() => ({ stats: 0, reads: 0 }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof Fs>()
  return {
    ...fs,
    statSync: (...args: Parameters<typeof fs.statSync>) => {
      io.stats++
      return fs.statSync(...args)
    },
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      io.reads++
      return fs.readFileSync(...args)
    }
  }
})

it.each([10, 100])('attributes cold Claude panes without login I/O across %i homes', (count) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-pane-homes-'))
  try {
    const accountHome = (id: string) => join(root, id)
    const systemDefaultHome = () => join(root, 'system')
    const settings = {
      ...getDefaultSettings(root),
      activeClaudeManagedAccountId: '0',
      activeClaudeManagedAccountIdsByRuntime: { host: '0', wsl: {} },
      claudeManagedAccounts: Array.from({ length: count }, (_, i) => ({
        id: String(i),
        email: 'a@example.test',
        managedAuthPath: join(root, 'saved', String(i)),
        authMethod: 'unknown' as const,
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      }))
    }
    mkdirSync(accountHome('1'))
    writeFileSync(claudeStateFile(accountHome('1')), '{}')
    const store = { getSettings: () => settings, updateSettings: vi.fn() }
    const service = new ClaudeAccountService(
      store,
      {
        evictInactiveClaudeCache: vi.fn(),
        refreshForClaudeAccountChange: vi.fn()
      },
      {
        router: {
          accountHome,
          systemDefaultHome,
          userConfigDir: systemDefaultHome,
          userHome: root,
          copiedLoginIntoSystemDefault: () => false,
          coveredBySystemDefault: () => true,
          systemDefaultLoginAsync: async () => null
        },
        syncForCurrentSelection: vi.fn(),
        publishAll: vi.fn(),
        prepareAccountFolder: vi.fn(),
        removeAccountFolder: vi.fn(),
        getRuntimeConfigDir: vi.fn()
      }
    )
    const pty = makePty()
    const snapshot = vi.fn((mode?: 'folders') => service.listAccounts(mode))
    const rt = makeMockRuntime(pty, {
      store: () => store,
      accounts: { getClaudeAccountsSnapshot: snapshot }
    })
    const lookup = (transcriptPath?: string, adapter = createClaudeAutomaticTerminalAdapter(rt)) =>
      adapter.paneAccount({
        agent: 'claude',
        pty,
        paneKey: PANE_KEY,
        session: { key: 'session_id', id: 's', transcriptPath }
      })
    io.stats = io.reads = 0
    expect(lookup()).toBeUndefined()
    expect(lookup('invalid')).toBeUndefined()
    expect(snapshot).not.toHaveBeenCalled()
    expect(lookup(join(root, 'saved', '1', 'projects', 'x', 's.jsonl'))).toBe('1')
    const adapter = createClaudeAutomaticTerminalAdapter(rt)
    expect(lookup(join(root, '1', 'projects', 'x', 's.jsonl'), adapter)).toBe('1')
    expect(lookup(join(root, 'system', 'projects', 'x', 's.jsonl'))).toBeNull()
    expect(lookup(join(root, 'custom', 'projects', 'x', 's.jsonl'))).toBeUndefined()
    expect(io).toEqual({ stats: 0, reads: 0 })
    // Control: the host selection still checks whether the active login uses System default.
    expect(adapter.hostAccount()).toBeNull()
    expect(io.stats).toBeGreaterThanOrEqual(count)
    expect(io.reads).toBeGreaterThan(0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
