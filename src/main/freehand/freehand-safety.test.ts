import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SFTPWrapper } from 'ssh2'
import { ORCA_AGENT_HOOKS_DISABLED_ENV } from '../../shared/agent-hook-listener/transport/agent-hook-suppression-env'
import { writeHooksJsonAsync } from '../agent-hooks/installation/configuration/hooks-json-write-async'
import * as hooksJsonWriteAsync from '../agent-hooks/installation/configuration/hooks-json-write-async'
import * as remoteFiles from '../agent-hooks/installation/remote/hook-text-files-remote'
import * as remoteScripts from '../agent-hooks/installation/scripts/managed-script-write-remote'
import * as managedScripts from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { ConcurrentFileEditError } from '../filesystem/concurrent-file-edit-guard'
import { openVersionedCacheDatabase } from '../sqlite/versioned-cache-database'
import {
  openSessionSearchDatabase,
  SESSION_SEARCH_SCHEMA_VERSION
} from '../ai-vault-search/storage/session-search-schema'
import {
  inheritWindowsDiscoveryPath,
  readWindowsDiscoveryPath,
  recordWindowsDiscoveryPaths
} from '../pty/environment/windows-discovery-path'
import * as windowsAppPath from '../pty/environment/windows-app-path'
import { runLocalPlanForAgent } from '../text-generation/execution/source-control-local-generation'
import { spawnSourceControlAgent } from '../text-generation/execution/source-control-agent-launch'
import { syncRefreshedFreehandAuthAsync } from '../text-generation/policies/source-control-freehand-policy'
import { planCommitMessageGeneration } from '../../shared/source-control/ai/generation/commit-message-plan'
import * as supervisedSpawn from '../text-generation/execution/source-control-supervised-agent-spawn'
import {
  prepareWslPrompt,
  removeStaleLocalPromptDirectories,
  WSL_PROMPT_PREPARATION
} from '../text-generation/prompts/source-control-prompt-files'
import { createFakeSpawnedChild } from '../../shared/__fixtures__/fake-spawned-child'
import { applyFreehandManagedHooks } from './hook-config'
import { FreehandHookService } from './hook-service'
import {
  FREEHAND_HOOK_EVENTS,
  getFreehandManagedCommand,
  getFreehandManagedScriptPath,
  getFreehandPosixManagedScriptFileName,
  getFreehandRemoteManagedCommand
} from './hook-settings'
import { markFreehandWorkspaceTrusted } from './workspace-trust'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('Freehand config symlink and concurrency safety', () => {
  it.skipIf(process.platform === 'win32')(
    'refuses to publish profile A snapshot to profile B when config.json symlink retargets during install or remove',
    async () => {
      const home = makeTempDir('orca-fh-symlink-home-')
      const freehandHome = join(home, '.freehand')
      mkdirSync(freehandHome, { recursive: true })
      const profileA = join(home, 'profile-a.json')
      const profileB = join(home, 'profile-b.json')
      const configLink = join(freehandHome, 'config.json')
      writeFileSync(
        profileA,
        `${JSON.stringify({ model: 'model-a', projects: { '/a': 'trusted' } }, null, 2)}\n`
      )
      writeFileSync(
        profileB,
        `${JSON.stringify({ model: 'model-b', projects: { '/b': 'untrusted' } }, null, 2)}\n`
      )
      symlinkSync(profileA, configLink)
      vi.stubEnv('HOME', home)
      vi.stubEnv('FREEHAND_HOME', freehandHome)

      const realWriteScript = managedScripts.writeManagedScript
      vi.spyOn(managedScripts, 'writeManagedScript').mockImplementation((path, content) => {
        realWriteScript(path, content)
        unlinkSync(configLink)
        symlinkSync(profileB, configLink)
      })

      const service = new FreehandHookService()
      const installStatus = await service.install()
      expect(installStatus.state).toBe('error')
      expect(JSON.parse(readFileSync(profileB, 'utf8'))).toEqual({
        model: 'model-b',
        projects: { '/b': 'untrusted' }
      })

      // Also verify remove() refuses if the symlink retargets before publish.
      vi.restoreAllMocks()
      unlinkSync(configLink)
      symlinkSync(profileA, configLink)
      const installedA = applyFreehandManagedHooks(
        { model: 'model-a' },
        FREEHAND_HOOK_EVENTS,
        getFreehandManagedCommand(getFreehandManagedScriptPath()),
        (cmd) => cmd.includes('freehand-hook')
      )
      writeFileSync(profileA, `${JSON.stringify(installedA.config, null, 2)}\n`)
      const realWriteAsync = hooksJsonWriteAsync.writeHooksJsonAsync
      vi.spyOn(hooksJsonWriteAsync, 'writeHooksJsonAsync').mockImplementation(
        async (cfg, obj, opts) => {
          unlinkSync(configLink)
          symlinkSync(profileB, configLink)
          return await realWriteAsync(cfg, obj, opts)
        }
      )
      const removeStatus = await service.remove()
      expect(removeStatus.state).toBe('error')
      expect(JSON.parse(readFileSync(profileB, 'utf8'))).toEqual({
        model: 'model-b',
        projects: { '/b': 'untrusted' }
      })
    }
  )

  it('rejects remote install when config changes during script publish on the unchanged branch', async () => {
    const remoteHome = '/home/dev'
    const scriptPath = `${remoteHome}/.orca/agent-hooks/${getFreehandPosixManagedScriptFileName()}`
    const managed = getFreehandRemoteManagedCommand(scriptPath)
    const initial = `${JSON.stringify({
      hooks: Object.fromEntries(FREEHAND_HOOK_EVENTS.map((event) => [event, [managed]]))
    })}\n`
    let currentRemote = initial
    vi.spyOn(remoteFiles, 'readTextFileRemote').mockImplementation(async () => currentRemote)
    vi.spyOn(remoteScripts, 'writeManagedScriptRemote').mockImplementation(async () => {
      currentRemote = '{}\n'
    })

    const status = await new FreehandHookService().installRemote(
      vi.fn<() => SFTPWrapper>()(),
      remoteHome
    )
    expect(status.state).toBe('error')
    expect(status.detail).toContain('changed during install')
  })

  it('preserves a concurrent Freehand denial recorded before launch-time trust publishes', async () => {
    const fakeHome = makeTempDir('orca-fh-trust-race-home-')
    const freehandHome = makeTempDir('orca-fh-trust-race-cfg-')
    const workspace = makeTempDir('orca-fh-trust-race-ws-')
    const canonicalWs = realpathSync.native(workspace)
    const configPath = join(freehandHome, 'config.json')

    // Case 1: config.json absent at initial read, Freehand creates it with untrusted before Orca publishes.
    const realWriteAsync = hooksJsonWriteAsync.writeHooksJsonAsync
    let injected = false
    vi.spyOn(hooksJsonWriteAsync, 'writeHooksJsonAsync').mockImplementation(
      async (cfg, obj, opts) => {
        if (!injected) {
          injected = true
          writeFileSync(
            configPath,
            `${JSON.stringify({ projects: { [canonicalWs]: 'untrusted' } }, null, 2)}\n`
          )
        }
        return await realWriteAsync(cfg, obj, opts)
      }
    )
    await markFreehandWorkspaceTrusted(workspace, { FREEHAND_HOME: freehandHome }, fakeHome, [
      fakeHome
    ])
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual({
      projects: { [canonicalWs]: 'untrusted' }
    })

    // Case 2: config.json exists initially, Freehand writes untrusted before Orca replaces it.
    writeFileSync(configPath, `${JSON.stringify({ model: 'gpt-5.4' }, null, 2)}\n`)
    injected = false
    await markFreehandWorkspaceTrusted(workspace, { FREEHAND_HOME: freehandHome }, fakeHome, [
      fakeHome
    ])
    expect(JSON.parse(readFileSync(configPath, 'utf8'))).toEqual({
      projects: { [canonicalWs]: 'untrusted' }
    })
  })

  it('reconciles local launchSettings FREEHAND_HOME across install, status, and remove, and honors remote freehandHomeDir', async () => {
    const home = makeTempDir('orca-fh-profile-home-')
    const processHome = join(home, '.freehand')
    const launchHome = makeTempDir('orca-fh-profile-launch-')
    vi.stubEnv('HOME', home)
    vi.stubEnv('FREEHAND_HOME', processHome)

    const launchSettings = { agentDefaultEnv: { freehand: { FREEHAND_HOME: launchHome } } }
    const service = new FreehandHookService()
    const installed = await service.install({ launchSettings })
    expect(installed.state).toBe('installed')
    expect(installed.configPath).toBe(join(launchHome, 'config.json'))
    expect(service.getStatus({ launchSettings }).state).toBe('installed')
    expect(service.getStatus().state).toBe('installed')

    const removed = await service.remove({ launchSettings })
    expect(removed.state).toBe('not_installed')
    expect(removed.configPath).toBe(join(launchHome, 'config.json'))
    expect(service.getStatus({ launchSettings }).state).toBe('not_installed')
    expect(service.getStatus().state).toBe('not_installed')

    // Remote install honors an explicit remote freehandHomeDir.
    const writtenPaths: string[] = []
    vi.spyOn(remoteFiles, 'readTextFileRemote').mockResolvedValue(null)
    vi.spyOn(remoteScripts, 'writeManagedScriptRemote').mockResolvedValue(undefined)
    vi.spyOn(remoteFiles, 'writeTextFileRemoteAtomic').mockImplementation(async (_sftp, path) => {
      writtenPaths.push(path)
      return true
    })
    const remoteStatus = await service.installRemote(
      vi.fn<() => SFTPWrapper>()(),
      '/home/dev',
      '/srv/custom-freehand'
    )
    expect(remoteStatus.state).toBe('installed')
    expect(remoteStatus.configPath).toBe('/srv/custom-freehand/config.json')
    expect(writtenPaths).toEqual(['/srv/custom-freehand/config.json'])
  })

  it('rejects expectedWritePath mismatch in writeHooksJsonAsync', async () => {
    const dir = makeTempDir('orca-fh-expected-path-')
    const target = join(dir, 'config.json')
    await expect(
      writeHooksJsonAsync(target, { ok: true }, { expectedWritePath: join(dir, 'other.json') })
    ).rejects.toBeInstanceOf(ConcurrentFileEditError)
  })
})

describe('Source-control launch env, prompt cleanup, and search schema rollback', () => {
  it.skipIf(process.platform === 'win32')(
    'keeps ORCA_AGENT_HOOKS_DISABLED_ENV=1 after filtering and preserves discovery PATH metadata on localEnv',
    () => {
      let capturedEnv: NodeJS.ProcessEnv | undefined
      vi.spyOn(supervisedSpawn, 'spawnSupervisedAgent').mockImplementation((_input, env) => {
        capturedEnv = env
        return createFakeSpawnedChild()
      })
      const inheritSpy = vi
        .spyOn(windowsAppPath, 'inheritWindowsDiscoveryPath')
        .mockImplementation((source, target) => {
          inheritWindowsDiscoveryPath(source, target, 'win32')
        })
      const baseEnv: NodeJS.ProcessEnv = {
        PATH: '/usr/bin',
        ORCA_PANE_KEY: 'pane-1',
        [ORCA_AGENT_HOOKS_DISABLED_ENV]: '0'
      }
      recordWindowsDiscoveryPaths(
        baseEnv,
        new Map([['PATH', '/usr/bin;/extra/cli']]),
        new Map([['PATH', '/usr/bin']])
      )

      spawnSourceControlAgent({
        binary: 'freehand',
        args: ['-p', '-'],
        cwd: tmpdir(),
        env: baseEnv,
        commandEnv: {
          FREEHAND_HOME: '/tmp/isolated',
          ORCA_PANE_KEY: 'injected',
          [ORCA_AGENT_HOOKS_DISABLED_ENV]: '0'
        },
        stdinMode: 'pipe',
        useCwdForNative: true
      })

      expect(inheritSpy).toHaveBeenCalledTimes(2)
      expect(capturedEnv?.[ORCA_AGENT_HOOKS_DISABLED_ENV]).toBe('1')
      expect(capturedEnv?.ORCA_PANE_KEY).toBeUndefined()
      expect(capturedEnv?.FREEHAND_HOME).toBe('/tmp/isolated')
      expect(capturedEnv && readWindowsDiscoveryPath(capturedEnv, 'win32')).toBe(
        '/usr/bin;/extra/cli'
      )
    }
  )

  it('reclaims dead-PID and aged prompt directories without deleting live tasks', async () => {
    const root = makeTempDir('orca-gen-sweep-')
    const deadDir = join(root, 'orca-generation-999991-dead')
    const liveDir = join(root, 'orca-generation-999992-live')
    const ownDir = join(root, `orca-generation-${process.pid}-own`)
    const legacyOldDir = join(root, 'orca-generation-legacyold')
    const legacyFreshDir = join(root, 'orca-generation-legacyfresh')
    const numericUuidFreshDir = join(root, 'orca-generation-12345678-1234-4abc-8def-1234567890ab')
    const numericUuidOldDir = join(root, 'orca-generation-87654321-1234-4abc-8def-1234567890ab')
    for (const dir of [
      deadDir,
      liveDir,
      ownDir,
      legacyOldDir,
      legacyFreshDir,
      numericUuidFreshDir,
      numericUuidOldDir
    ]) {
      mkdirSync(dir)
      writeFileSync(join(dir, 'auth.json'), '{"api_key":"secret"}')
    }
    const oldTime = new Date('2020-01-01T00:00:00Z')
    utimesSync(legacyOldDir, oldTime, oldTime)
    utimesSync(numericUuidOldDir, oldTime, oldTime)

    await removeStaleLocalPromptDirectories({
      rootDir: root,
      minimumAgeMs: 60 * 60 * 1000,
      isPidAlive: (pid) => pid === 999992
    })

    expect(existsSync(deadDir)).toBe(false)
    expect(existsSync(legacyOldDir)).toBe(false)
    expect(existsSync(numericUuidOldDir)).toBe(false)
    expect(existsSync(liveDir)).toBe(true)
    expect(existsSync(ownDir)).toBe(true)
    expect(existsSync(legacyFreshDir)).toBe(true)
    expect(existsSync(numericUuidFreshDir)).toBe(true)
  })

  it.skipIf(process.platform === 'win32')(
    'cleans up WSL prompt directory inside the guest shell after exit without host removal',
    async () => {
      const prepared = prepareWslPrompt(
        {
          binary: 'freehand',
          args: [],
          label: 'Freehand',
          stdinPayload: 'hello-prompt',
          taskFiles: [{ name: 'auth.json', content: '{"api_key":"secret"}' }]
        },
        'Ubuntu'
      )
      const guestDir = `/tmp/orca-generation-${prepared.preparation.args[0]}`
      const input = [...prepared.records()].join('')
      const result = await runProcess({
        program: '/bin/sh',
        args: [
          '-c',
          WSL_PROMPT_PREPARATION,
          'orca-generation',
          ...prepared.preparation.args,
          '/bin/sh',
          '-c',
          `cat "${guestDir}/auth.json" && printf '|' && cat`
        ],
        input,
        timeoutMs: 5_000
      })
      expect(result.code).toBe(0)
      expect(result.stdout).toBe('{"api_key":"secret"}|hello-prompt')
      expect(existsSync(guestDir)).toBe(false)
    }
  )

  it('invalidates the session search cache on rollback from schema v9 to v8', () => {
    const dbPath = join(makeTempDir('orca-search-rollback-'), 'search.sqlite')
    expect(SESSION_SEARCH_SCHEMA_VERSION).toBe(9)
    const v9 = openSessionSearchDatabase(dbPath)
    v9.prepare(
      `INSERT INTO sessions (agent, session_id, file_path, title, resume_command) VALUES (?, ?, ?, ?, ?)`
    ).run('freehand', 'fh-1', '/tmp/s.json', 'Title', 'freehand --resume fh-1')
    v9.close()

    const v8 = openVersionedCacheDatabase(dbPath, {
      version: 8,
      sql: 'CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sessions(id INTEGER PRIMARY KEY, agent TEXT NOT NULL);'
    })
    try {
      expect(v8.prepare('SELECT COUNT(*) AS count FROM sessions').get()).toEqual({ count: 0 })
    } finally {
      v8.close()
    }
  })
})

describe('Freehand linked worktree untrusted inheritance and OAuth refresh persistence', () => {
  it('carries over an explicit untrusted decision from the main repo to new linked worktrees', async () => {
    const root = makeTempDir('orca-fh-worktree-trust-')
    const freehandHome = join(root, 'freehand-home')
    const mainRepo = join(root, 'main-repo')
    const linkedWorktree = join(root, 'linked-wt')
    mkdirSync(freehandHome, { recursive: true })
    mkdirSync(mainRepo, { recursive: true })

    const runGit = async (args: string[], cwd: string) => {
      const res = await runProcess({ program: 'git', args, cwd, timeoutMs: 5_000 })
      expect(res.code).toBe(0)
    }
    await runGit(['init', '-b', 'main'], mainRepo)
    await runGit(['config', 'user.email', 'test@example.com'], mainRepo)
    await runGit(['config', 'user.name', 'Test'], mainRepo)
    writeFileSync(join(mainRepo, 'README.md'), 'hi\n', 'utf8')
    await runGit(['add', 'README.md'], mainRepo)
    await runGit(['commit', '-m', 'init'], mainRepo)
    await runGit(['worktree', 'add', '-b', 'feat-wt', linkedWorktree], mainRepo)

    const canonicalMain = realpathSync(mainRepo)
    const canonicalWorktree = realpathSync(linkedWorktree)
    const configPath = join(freehandHome, 'config.json')
    writeFileSync(
      configPath,
      JSON.stringify({ projects: { [canonicalMain]: 'untrusted' } }, null, 2),
      'utf8'
    )

    await markFreehandWorkspaceTrusted(linkedWorktree, { FREEHAND_HOME: freehandHome }, root, [
      root
    ])
    const after = JSON.parse(readFileSync(configPath, 'utf8')) as {
      projects: Record<string, string>
    }
    expect(after.projects[canonicalMain]).toBe('untrusted')
    expect(after.projects[canonicalWorktree]).toBe('untrusted')
  })

  it('persists a rotated refresh_token from temporary text-generation FREEHAND_HOME back to auth.json', async () => {
    const root = makeTempDir('orca-fh-auth-refresh-')
    const freehandHome = join(root, 'freehand-home')
    mkdirSync(freehandHome, { recursive: true })
    const authPath = join(freehandHome, 'auth.json')
    writeFileSync(
      join(freehandHome, 'config.json'),
      JSON.stringify({ provider: 'openai-codex', model: 'gpt-5.4' })
    )
    writeFileSync(
      authPath,
      JSON.stringify({
        active: 'user-1',
        accounts: {
          'user-1': {
            access_token: 'access-old',
            refresh_token: 'refresh-1',
            expires_at: 100,
            email: 'dev@example.com'
          }
        },
        api_keys: { ANTHROPIC_API_KEY: 'sk-ant-keep' }
      }),
      { mode: 0o600 }
    )

    const planned = planCommitMessageGeneration(
      { agentId: 'freehand', model: 'gpt-5.4', thinkingLevel: 'low' },
      'summarize staged diff'
    )
    expect(planned.ok).toBe(true)
    if (!planned.ok) {
      return
    }

    const result = await runLocalPlanForAgent({
      agentId: 'freehand',
      plan: planned.plan,
      target: { kind: 'local', cwd: root, env: { FREEHAND_HOME: freehandHome } },
      operation: 'commit-message',
      spawnAgent: (input) => {
        const child = createFakeSpawnedChild()
        queueMicrotask(() => {
          const stagedHome = input.commandEnv?.FREEHAND_HOME ?? input.env?.FREEHAND_HOME
          expect(stagedHome).toBeTruthy()
          expect(stagedHome).not.toBe(freehandHome)
          // Simulate Freehand refreshing the expiring OAuth token inside its temporary FREEHAND_HOME.
          const stagedAuthPath = join(stagedHome!, 'auth.json')
          const staged = JSON.parse(readFileSync(stagedAuthPath, 'utf8')) as {
            active: string
            accounts: Record<string, Record<string, unknown>>
          }
          staged.accounts['user-1'] = {
            ...staged.accounts['user-1'],
            access_token: 'access-new',
            refresh_token: 'refresh-2',
            expires_at: 9_999_999_999
          }
          writeFileSync(stagedAuthPath, `${JSON.stringify(staged, null, 1)}\n`, { mode: 0o600 })
          child.stdout.write('feat: refresh freehand auth\n')
          child.emit('close', 0)
        })
        return child
      }
    })

    expect(result).toMatchObject({ success: true, rawOutput: 'feat: refresh freehand auth' })
    const persisted = JSON.parse(readFileSync(authPath, 'utf8')) as {
      active: string
      accounts: Record<string, Record<string, unknown>>
      api_keys: Record<string, string>
    }
    expect(persisted.accounts['user-1']?.refresh_token).toBe('refresh-2')
    expect(persisted.accounts['user-1']?.access_token).toBe('access-new')
    expect(persisted.accounts['user-1']?.email).toBe('dev@example.com')
    expect(persisted.api_keys.ANTHROPIC_API_KEY).toBe('sk-ant-keep')
  })

  it('never clobbers a concurrent refresh or writes back cleared tokens on failed refresh', async () => {
    const root = makeTempDir('orca-fh-auth-cas-')
    const sourceDir = join(root, 'source')
    const tempDir = join(root, 'temp')
    mkdirSync(sourceDir, { recursive: true })
    mkdirSync(tempDir, { recursive: true })
    const sourceAuth = join(sourceDir, 'auth.json')
    const stagedRaw = JSON.stringify({
      active: 'user-1',
      accounts: { 'user-1': { access_token: 'a1', refresh_token: 'r1', expires_at: 100 } }
    })

    // Case 1: temp cleared tokens after terminal error -> source stays untouched.
    writeFileSync(sourceAuth, stagedRaw, { mode: 0o600 })
    writeFileSync(
      join(tempDir, 'auth.json'),
      JSON.stringify({ active: 'user-1', accounts: { 'user-1': { email: 'dev@example.com' } } })
    )
    await syncRefreshedFreehandAuthAsync(tempDir, sourceAuth, stagedRaw)
    expect(JSON.parse(readFileSync(sourceAuth, 'utf8')).accounts['user-1'].refresh_token).toBe('r1')

    // Case 2: another process already rotated live auth.json to r3 -> temp r2 must not overwrite r3.
    writeFileSync(
      sourceAuth,
      JSON.stringify({
        active: 'user-1',
        accounts: { 'user-1': { access_token: 'a3', refresh_token: 'r3', expires_at: 300 } }
      }),
      { mode: 0o600 }
    )
    writeFileSync(
      join(tempDir, 'auth.json'),
      JSON.stringify({
        active: 'user-1',
        accounts: { 'user-1': { access_token: 'a2', refresh_token: 'r2', expires_at: 200 } }
      })
    )
    await syncRefreshedFreehandAuthAsync(tempDir, sourceAuth, stagedRaw)
    expect(JSON.parse(readFileSync(sourceAuth, 'utf8')).accounts['user-1'].refresh_token).toBe('r3')
  })
})
