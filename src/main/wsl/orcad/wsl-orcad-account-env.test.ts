import { lstat, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { isWslUserActFor, wslUserActSettlement } from '../discovery/wsl-user-act-scope'
import { unshareCodexAccountHistory } from '../../codex/history/shared-store/codex-account-history-links'
import { WslCodexAccountHistoryLaunches } from '../../codex/history/shared-store/wsl-codex-account-history'
import { createWslPrivateHistoryEvidence } from '../../codex/history/shared-store/wsl-private-codex-history'
import { TerminalSpawnDeferredError } from '../../daemon/admission/terminal-spawn-deferred-error'
import {
  withWslOrcadAccountEnv,
  type WslOrcadAccountEnvDependencies
} from './wsl-orcad-account-env'

it('does not grant a paired passive restore permission to start WSL without spawnIntent', async () => {
  const platform = process.platform
  const distro = 'OrcaQA'
  Object.defineProperty(process, 'platform', { value: 'win32' })
  try {
    const approvals: boolean[] = []
    const dependencies: WslOrcadAccountEnvDependencies = {
      prepareClaudeLaunch: async () => {
        throw new Error('This test launches Codex')
      },
      claudeTerminalEnv: () => ({}),
      prepareCodexHome: async () => {
        approvals.push(isWslUserActFor(distro))
        return '/home/qa/.codex'
      },
      managedAccountSelected: () => true,
      accountNotApplied: () => {}
    }
    const call = {
      environmentId: 'wsl-host',
      method: 'terminal.create',
      params: { launchAgent: 'codex' },
      hostSupports: async () => 'unsupported' as const
    }
    const passive = await withWslOrcadAccountEnv(
      { ...call, wslPassiveRestore: true },
      dependencies,
      () => distro
    )
    const explicit = await withWslOrcadAccountEnv(call, dependencies, () => distro)
    expect(passive).toEqual(explicit)
    expect(approvals).toEqual([false, true])
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
  }
})

it.skipIf(process.platform === 'win32')(
  'unlinks shared history before a paired plain shell exposes the selected private home',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-paired-private-history-'))
    const platform = process.platform
    const accountHome = join(root, 'account')
    const storeHome = join(root, 'store')
    const linkedSessions = join(accountHome, 'sessions')
    const distro = 'OrcaQA'
    const evidence = createWslPrivateHistoryEvidence(() => root)
    let channels = 0
    const history = new WslCodexAccountHistoryLaunches(async () => {
      channels += 1
      const closed = Promise.withResolvers<void>()
      return {
        close: closed.resolve,
        closed: closed.promise,
        retired: closed.promise,
        request: (request) => ({
          id: 1,
          ready: Promise.resolve(false),
          result:
            request.op === 'pass' && request.mode === 'unshare'
              ? unshareCodexAccountHistory({
                  accountHome: request.accountHome,
                  storeHome: request.storeHome,
                  onWarning: (error) => {
                    throw error
                  }
                }).then((complete) => ({ result: complete ? 'unshared' : 'incomplete' }))
              : Promise.resolve({ result: 'pending' })
        })
      }
    }, evidence)
    const dependencies = {
      prepareClaudeLaunch: async () => {
        throw new Error('This test launches a plain shell')
      },
      claudeTerminalEnv: () => ({}),
      privateCodexHistorySelected: () => true,
      prepareCodexHome: async () => {
        await history.prepareLaunch(
          {
            distro,
            storeHome,
            launchedHome: accountHome,
            accountHomes: [accountHome],
            shared: false,
            sourceHome: null
          },
          wslUserActSettlement(distro)
        )
        return accountHome
      },
      managedAccountSelected: () => true,
      accountNotApplied: () => {}
    } satisfies WslOrcadAccountEnvDependencies
    const call = {
      environmentId: 'wsl-host',
      method: 'terminal.create',
      params: { worktree: 'project' },
      hostSupports: async () => 'supported' as const
    }
    try {
      await mkdir(join(storeHome, 'sessions'), { recursive: true })
      await mkdir(accountHome)
      await symlink(join(storeHome, 'sessions'), linkedSessions, 'dir')
      Object.defineProperty(process, 'platform', { value: 'win32' })
      await withWslOrcadAccountEnv({ ...call, wslPassiveRestore: true }, dependencies, () => distro)
      expect(channels).toBe(0)
      expect((await lstat(linkedSessions)).isSymbolicLink()).toBe(true)
      const explicit = await withWslOrcadAccountEnv(call, dependencies, () => distro)
      expect(explicit).toEqual({
        ok: true,
        params: { ...call.params, env: { CODEX_HOME: accountHome } }
      })
      expect((await lstat(linkedSessions)).isDirectory()).toBe(true)
      expect(await evidence.has(distro, accountHome)).toBe(true)
    } finally {
      Object.defineProperty(process, 'platform', { value: platform })
      history.cancelImports()
      await rm(root, { recursive: true, force: true })
    }
  }
)

it('holds a local WSL Codex restore without private proof and leaves nested SSH on its existing route', async () => {
  const dependencies: WslOrcadAccountEnvDependencies = {
    assertPassiveCodexHistory: async () => {
      throw new TerminalSpawnDeferredError('user_resume_required')
    },
    prepareClaudeLaunch: async () => {
      throw new Error('This test restores Codex')
    },
    claudeTerminalEnv: () => ({}),
    prepareCodexHome: async () => null,
    managedAccountSelected: () => true,
    accountNotApplied: () => {}
  }
  const call = {
    environmentId: 'wsl-host',
    method: 'terminal.ensureAgentSession',
    params: { kind: 'explicit', agent: 'codex', spawnIntent: 'automatic-restore' },
    wslPassiveRestore: true,
    hostSupports: async () => 'supported' as const
  }
  expect(await withWslOrcadAccountEnv(call, dependencies, () => 'OrcaQA')).toEqual({
    ok: false,
    message: 'terminal_spawn_deferred:user_resume_required'
  })
  const nested = { ...call, nestedSshTargetId: 'ssh-host' }
  expect(await withWslOrcadAccountEnv(nested, dependencies, () => 'OrcaQA')).toEqual({
    ok: true,
    params: call.params
  })
})

it('passes an explicit nested SSH Codex launch to its owner without preparing the WSL account', async () => {
  const dependencies: WslOrcadAccountEnvDependencies = {
    prepareClaudeLaunch: async () => {
      throw new Error('This test launches Codex')
    },
    claudeTerminalEnv: () => ({}),
    prepareCodexHome: async () => {
      throw new TerminalSpawnDeferredError('user_resume_required')
    },
    managedAccountSelected: () => true,
    accountNotApplied: () => {}
  }
  const params = { kind: 'explicit', agent: 'codex', spawnIntent: 'user-resume' }
  const call = {
    environmentId: 'wsl-host',
    method: 'terminal.ensureAgentSession',
    params,
    hostSupports: async () => 'supported' as const
  }
  const resolveDistro = () => 'OrcaQA'
  expect(await withWslOrcadAccountEnv(call, dependencies, resolveDistro)).toEqual({
    ok: false,
    message: 'terminal_spawn_deferred:user_resume_required'
  })
  expect(
    await withWslOrcadAccountEnv(
      { ...call, nestedSshTargetId: 'ssh-host' },
      dependencies,
      resolveDistro
    )
  ).toEqual({ ok: true, params })
})
