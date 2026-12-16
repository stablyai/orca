import type * as NodeFs from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backupRealHomeHooksJsonOnce } from '../../hooks/reconciliation/codex-real-home-hooks-json'
import { reconcileCodexSource } from './codex-source-transition'
import { getCodexSettingsBaselinePath, readCodexSettingsBaseline } from './config-settings-baseline'
import { syncSystemConfigIntoManagedCodexHome } from './codex-config-mirror'
import {
  startCodexThreadLockProbe,
  WRITER_LOCKS
} from '../../history/shared-store/codex-thread-writer-locks'

const fault = vi.hoisted(() => ({ capture: (_point: string) => {}, deny: false, copy: false }))
vi.mock('node:fs', async (load) => {
  const fs = await load<typeof NodeFs>()
  return {
    ...fs,
    linkSync(from: string, to: string) {
      fs.linkSync(from, to)
      if (to.endsWith('baseline.json')) {
        fault.capture('pending')
      }
      if (to.endsWith('config.toml')) {
        fault.capture('toml')
      }
    },
    unlinkSync(path: string) {
      fs.unlinkSync(path)
      if (path.endsWith('skills')) {
        fault.capture('unlink')
      }
    },
    symlinkSync(from: string, to: string, type?: 'file' | 'dir' | 'junction') {
      if (fault.copy && to.endsWith('AGENTS.md')) {
        throw new Error('no file links')
      }
      fs.symlinkSync(from, to, type)
      if (to.endsWith('skills')) {
        fault.capture('linked')
      }
    },
    cpSync(from: string, to: string, options: Parameters<typeof cpSync>[2]) {
      fs.cpSync(from, to, options)
      if (to.includes('.orca-copy-')) {
        fault.capture('copy')
      }
    },
    renameSync(from: string, to: string) {
      if (to.endsWith('AGENTS.md')) {
        fault.capture('marked')
      }
      fs.renameSync(from, to)
    },
    writeFileSync(path: string, ...args: [string]) {
      if (fault.deny && path.includes('baseline.json')) {
        throw new Error('denied')
      }
      fs.writeFileSync(path, ...args)
      if (path.endsWith('trust-provenance.json')) {
        fault.capture('trust')
      }
    }
  }
})

const roots: string[] = []
afterEach(() => {
  fault.capture = () => {}
  fault.copy = fault.deny = false
  for (const path of roots.splice(0)) {
    rmSync(path, { recursive: true, force: true })
  }
  vi.unstubAllEnvs()
})

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-rebind-')))
  roots.push(root)
  vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'data'))
  const source = (name: string) => {
    const path = join(root, name)
    mkdirSync(join(path, 'skills'), { recursive: true })
    writeFileSync(join(path, 'AGENTS.md'), name)
    writeFileSync(
      join(path, 'hooks.json'),
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: name }] }] } })
    )
    if (name !== 'C') {
      writeFileSync(
        join(path, 'config.toml'),
        `model = "${name}"\n[mcp_servers.${name}]\ncommand = "${name}"\n`
      )
    }
    return { path, identity: path }
  }
  const a = source('A'),
    b = source('B'),
    c = source('C')
  const home = join(root, 'account')
  mkdirSync(home)
  writeFileSync(join(home, 'auth.json'), 'private')
  writeFileSync(join(home, '.orca-managed-home'), 'account\n')
  writeFileSync(join(home, 'config.toml'), '[mcp_servers.private]\ncommand = "private"\n')
  expect(
    syncSystemConfigIntoManagedCodexHome({ runtimeHomePath: home, systemHomePath: a.path })
  ).toBe(true)
  const config = join(home, 'config.toml')
  writeFileSync(
    config,
    readFileSync(config, 'utf8').replace('model = "A"', 'model = "unpublished"')
  )
  symlinkSync(join(a.path, 'skills'), join(home, 'skills'), 'junction')
  mkdirSync(join(b.path, 'themes'))
  symlinkSync(join(b.path, 'themes'), join(home, 'themes'), 'junction')
  const run = (selected: typeof a, runtimeHomePath = home, shared?: boolean) =>
    reconcileCodexSource({
      selected,
      runtimeHomePath,
      legacy: a,
      isCurrent: () => true,
      history:
        shared === undefined
          ? undefined
          : { shared, indexPendingDir: join(root, 'index'), sqliteOverride: false }
    })
  return { a, b, c, root, home, run }
}

it('recovers each published state directly to the selected source, including the old source', async () => {
  const { a, b, c, root, home, run } = fixture()
  const cuts = new Map<string, string>()
  fault.copy = true
  fault.capture = (point) => {
    if (cuts.has(point)) {
      return
    }
    const saved = join(root, point)
    cuts.set(point, saved)
    cpSync(home, saved, { recursive: true, verbatimSymlinks: true })
  }
  expect(await run(b)).toBe('committed')
  fault.capture = () => {}
  expect([...cuts.keys()]).toEqual([
    'pending',
    'unlink',
    'linked',
    'copy',
    'marked',
    'toml',
    'trust'
  ])
  const contents = (dir: string) => readFileSync(join(dir, 'config.toml'), 'utf8')
  for (const [point, saved] of cuts) {
    for (const selected of [a, b, c]) {
      const name = selected === a ? 'A' : selected === b ? 'B' : 'C'
      const account = join(root, point + name)
      cpSync(saved, account, { recursive: true, verbatimSymlinks: true })
      expect(await run(selected, account), point + name).toBe('committed')
      expect(readCodexSettingsBaseline(account)?.pending).toBeUndefined()
      expect(realpathSync(join(account, 'skills'))).toBe(join(selected.path, 'skills'))
      expect(realpathSync(join(account, 'themes'))).toBe(join(b.path, 'themes'))
      expect(readFileSync(join(account, 'AGENTS.md'), 'utf8')).toBe(name)
      expect(readdirSync(account).some((n) => n.startsWith('.orca-copy-'))).toBe(false)
      expect(readFileSync(join(account, 'auth.json'), 'utf8')).toBe('private')
      expect(contents(account)).toContain('[mcp_servers.private]')
      expect(contents(account).includes('[mcp_servers.B]')).toBe(selected === b)
      expect(contents(account)).not.toContain('unpublished')
      expect(contents(a.path)).toBe('model = "A"\n[mcp_servers.A]\ncommand = "A"\n')
      expect(contents(b.path)).toBe('model = "B"\n[mcp_servers.B]\ncommand = "B"\n')
      expect(existsSync(join(c.path, 'config.toml'))).toBe(false)
      expect(readFileSync(join(account, 'hooks.json'), 'utf8')).toContain(`"command": "${name}"`)
    }
  }
  const edited = join(root, 'tomlA')
  writeFileSync(
    join(edited, 'config.toml'),
    contents(edited).replace('model = "A"', 'model = "edited"')
  )
  expect(
    syncSystemConfigIntoManagedCodexHome({ runtimeHomePath: edited, systemHomePath: a.path })
  ).toBe(true)
  expect(contents(a.path)).toContain('model = "edited"')
  expect(contents(b.path)).not.toContain('edited')
  const custom = join(root, 'tomlB')
  writeFileSync(
    join(custom, 'config.toml'),
    contents(custom).replace('model = "B"', 'model = "custom"')
  )
  expect(
    syncSystemConfigIntoManagedCodexHome({
      runtimeHomePath: custom,
      systemHomePath: b.path,
      source: b
    })
  ).toBe(true)
  expect(contents(b.path)).toContain('model = "custom"')
  expect(contents(a.path)).not.toContain('custom')
  expect(readCodexSettingsBaseline(custom)?.source).toEqual(b)
})

it('keeps the old projection on denied publication and never commits over a newer pending pass', async () => {
  const { a, b, c, home, run } = fixture()
  fault.deny = true
  expect(await run(b)).toBe('pending')
  expect(realpathSync(join(home, 'skills'))).toBe(join(a.path, 'skills'))
  fault.deny = false
  fault.capture = (point) => {
    if (point === 'trust') {
      const path = getCodexSettingsBaselinePath(home)
      writeFileSync(path, `${readFileSync(path, 'utf8')} `)
    }
  }
  expect(await run(b)).toBe('pending')
  expect(await run(c)).toBe('pending')
  expect(readCodexSettingsBaseline(home)?.pending?.pendingSources).toEqual([b, c])
  fault.capture = () => {}
  expect(await run(a)).toBe('committed')
  expect(readFileSync(join(a.path, 'config.toml'), 'utf8')).not.toContain('unpublished')
})

it('leaves shared history on a busy store and detaches it before switching or going private', async () => {
  const { a, b, c, home, run } = fixture()
  for (const name of [WRITER_LOCKS, 'sessions', 'archived_sessions']) {
    mkdirSync(join(a.path, name))
    symlinkSync(join(a.path, name), join(home, name), 'junction')
  }
  writeFileSync(join(a.path, 'sessions', 'old'), 'old')
  const hold = await startCodexThreadLockProbe([join(a.path, WRITER_LOCKS)], true)
  if (hold?.answer !== 'ready') {
    throw new Error('missing lock helper')
  }
  try {
    expect(await run(b, home, true)).toBe('pending')
    expect(realpathSync(join(home, 'sessions'))).toBe(join(a.path, 'sessions'))
  } finally {
    await hold.release()
  }
  expect(await run(b, home, true)).toBe('committed')
  expect(realpathSync(join(home, 'sessions'))).toBe(join(b.path, 'sessions'))
  expect(existsSync(join(b.path, 'sessions', 'old'))).toBe(false)
  expect(await run(c, home, false)).toBe('committed')
  expect(realpathSync(join(home, 'sessions'))).toBe(join(home, 'sessions'))
  expect(readFileSync(join(home, 'config.toml'), 'utf8')).not.toContain('sqlite_home')
  expect(readFileSync(join(a.path, 'sessions', 'old'), 'utf8')).toBe('old')
})

it('retains the first pristine hooks file per source, including the legacy name', () => {
  const { root, b, c } = fixture()
  backupRealHomeHooksJsonOnce(root, 'A')
  backupRealHomeHooksJsonOnce(root, 'B', b.identity)
  backupRealHomeHooksJsonOnce(root, 'C', c.identity)
  backupRealHomeHooksJsonOnce(root, 'later', b.identity)
  const backups = join(root, 'codex-real-home-hooks')
  expect(readFileSync(join(backups, 'hooks.json.pre-orca'), 'utf8')).toBe('A')
  expect(
    readdirSync(backups, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => readFileSync(join(backups, entry.name, 'hooks.json.pre-orca'), 'utf8'))
      .sort()
  ).toEqual(['B', 'C'])
})
