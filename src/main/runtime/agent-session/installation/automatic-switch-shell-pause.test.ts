import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { activeCooldownKeys } from '#shared/settings/account-fallback-cooldowns'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { claudeStateFile } from '../../../claude-accounts/sign-in/claude-account-folder'
import { CLAUDE_NON_SUBSCRIPTION_ENV } from '../../../claude/structured/lifecycle/claude-structured-acquisition-message'
import { createPauseSweepRig } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-account-switch-pause.test-fixture'
import type { AutomaticSwitchStop } from '../../../providers/accounts/automatic-switch-adapter'
import type * as shellProbeLifetime from '../../../shell-environment/shell-probe-lifetime'
import {
  captureHostShellEnvironment,
  hostShellEnvironment,
  hostShellEnvironmentRevision
} from '../environment/structured-agent-shell-environment'
import {
  createHostAutomaticSwitchAdapters,
  type HostAutomaticSwitchAdapterDeps
} from './automatic-switch-host-adapters'

const pendingShellProbes = vi.hoisted(() => new Set<Promise<void>>())
vi.mock('../../../shell-environment/shell-probe-lifetime', async (original) => {
  const actual = await original<typeof shellProbeLifetime>()
  return {
    ...actual,
    spawnShellProbe: (...args: Parameters<typeof actual.spawnShellProbe>) => {
      const child = actual.spawnShellProbe(...args)
      const done = new Promise<void>((resolve) => {
        let settled = false
        const finish = () => {
          if (settled) {
            return
          }
          settled = true
          // Yield past this event turn so login-shell-environment's close/capture microtasks settle.
          setImmediate(() => {
            pendingShellProbes.delete(done)
            resolve()
          })
        }
        child.once('close', finish)
        child.once('error', finish)
      })
      pendingShellProbes.add(done)
      return child
    }
  }
})

async function waitForStartedShellProbes(): Promise<void> {
  while (pendingShellProbes.size > 0) {
    await Promise.all(pendingShellProbes)
  }
}

type HostAccountSelectionService = NonNullable<
  ReturnType<HostAutomaticSwitchAdapterDeps['hostAccountSelection']>
>

function emptyTerminalRuntime(): HostAutomaticSwitchAdapterDeps['terminalRuntime'] {
  return {
    ptysById: new Map(),
    ptyController: () => null,
    restartedClaudePanes: new Map(),
    getClaudeSelectionEpoch: () => 0,
    agyTerminalNotes: new Map(),
    agyPanePlans: async () => {},
    handleByPtyId: new Map(),
    claudeAgentTeams: { holdsHandle: () => false },
    accounts: { getClaudeAccountsSnapshot: () => ({ accounts: [], activeAccountId: null }) },
    store: () => undefined,
    isReattachedPty: () => false,
    paneOfPty: () => ({ paneKey: null }),
    listClaudePanes: () => [],
    snapshotAgyHostPtys: () => [],
    claudePaneOf: () => null,
    getAgentStatusRowsForPane: () => [],
    agyTerminalOf: () => null,
    agyInFront: async () => false,
    forgetAgyInvocation: () => {},
    codexPaneAccount: () => null,
    persistedPaneAccounts: {
      match: () => ({ matched: false, hasRecord: false }),
      note: () => {},
      forget: () => {}
    }
  }
}

function seedClaudeAccounts(
  root: string,
  getSettings: () => ReturnType<ReturnType<typeof createPauseSweepRig>['settings']>
) {
  const router = new ClaudeProfileRouter({
    getSettings,
    dataRoot: root,
    userHome: root,
    env: {}
  })
  installClaudeProfileRouter(router)
  return router
}

function seedClaudeAccountDirs(
  router: ClaudeProfileRouter,
  root: string,
  settings: ReturnType<ReturnType<typeof createPauseSweepRig>['settings']>
) {
  for (const { id, email } of settings.claudeManagedAccounts ?? []) {
    const folder = router.accountHome(id)
    mkdirSync(folder, { recursive: true })
    writeFileSync(
      claudeStateFile(folder, root),
      JSON.stringify({ oauthAccount: { emailAddress: email ?? `${id}@example.test` } })
    )
    writeFileSync(
      join(folder, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'fixture' } })
    )
  }
}

function writeCountingShell(
  root: string,
  extraEnv = '',
  failTimes = 0
): { shell: string; count: () => number } {
  const counterFile = join(root, 'shell-count')
  const shell = join(root, 'fake-login-shell')
  writeFileSync(
    shell,
    `#!/bin/sh
n=0
if [ -f "${counterFile}" ]; then n=$(cat "${counterFile}"); fi
n=$((n + 1))
printf '%s' "$n" > "${counterFile}"
if [ "$n" -le "${failTimes}" ]; then exit 1; fi
printf '\\0__ORCA_LOGIN_SHELL_ENV_START__\\0HOME=${root}\\0PATH=/usr/bin:/bin\\0SHELL_TICK=%s\\0${extraEnv}__ORCA_LOGIN_SHELL_ENV_END__\\0' "$n"
`,
    { mode: 0o755 }
  )
  return {
    shell,
    count: () =>
      readFileSync(counterFile, 'utf8').trim() ? Number(readFileSync(counterFile, 'utf8')) : 0
  }
}

function createClaudeShellPauseRig(
  root: string,
  startAt: number,
  onSelect: () => Promise<never>,
  onStop?: (reason: AutomaticSwitchStop) => void
) {
  let rig!: ReturnType<typeof createPauseSweepRig>
  const router = seedClaudeAccounts(root, () => rig.settings())
  const home = { variable: 'CLAUDE_CONFIG_DIR' as const, path: router.accountHome('a') }
  rig = createPauseSweepRig(
    'claude',
    (request) =>
      hostAdapter.switch({
        ...request,
        stop: (reason) => {
          onStop?.(reason)
          return request.stop?.(reason)
        }
      }),
    {
      root,
      now: startAt,
      home,
      shellEnvironmentRevision: hostShellEnvironmentRevision
    }
  )
  seedClaudeAccountDirs(router, root, rig.settings())
  const hostSelection = {
    accountMutationIdle: () => true,
    markAccountSignedOut: async () => {},
    selectHostAccountIfIdle: onSelect
  } satisfies Pick<
    HostAccountSelectionService,
    'accountMutationIdle' | 'markAccountSignedOut' | 'selectHostAccountIfIdle'
  >
  const hostAdapter = createHostAutomaticSwitchAdapters({
    settings: rig.settings,
    isAgyHost: () => false,
    stateKey: (provider, extra) => rig.stateKey(provider, extra),
    cooldownKeys: (provider, at) => activeCooldownKeys(rig.settings(), provider, null, at),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: HostAutomaticSwitchAdapterDeps requires a class with private members; this test only exercises the three methods checked by satisfies above.
    hostAccountSelection: () => hostSelection as unknown as HostAccountSelectionService,
    usageRateLimits: () => null,
    structuredAgentLaunchEnv: () => ({}),
    launchHome: async () => home,
    hostLaunchHome: async () => home,
    resolveWorkspacePath: async () => root,
    requireStore: () => ({
      getSettings: rig.settings,
      updateSettings: rig.applySettings,
      flushPendingOrThrowAsync: async () => {}
    }),
    onAntigravityAccountSwitched: async () => ({}),
    terminalRuntime: emptyTerminalRuntime()
  }).get('claude')!
  return rig
}

it.runIf(process.platform !== 'win32')(
  'keeps the 60s Claude failure pause when the login shell exports a changing value, while a real recapture still ends it',
  async () => {
    const t0 = 1_800_000_000_000
    vi.useFakeTimers({ toFake: ['Date'], now: t0 })
    const root = mkdtempSync(join(tmpdir(), 'orca-switch-shell-pause-'))
    const { shell, count } = writeCountingShell(root)
    vi.stubEnv('SHELL', shell)
    for (const name of CLAUDE_NON_SUBSCRIPTION_ENV) {
      vi.stubEnv(name, undefined)
    }
    onTestFinished(async () => {
      await waitForStartedShellProbes()
      vi.useRealTimers()
      vi.unstubAllEnvs()
      installClaudeProfileRouter(undefined)
      rmSync(root, { recursive: true, force: true })
    })

    // Warm the first login-shell capture, then move past the 10s TTL.
    await hostShellEnvironment()
    expect(count()).toBe(1)
    const startAt = t0 + 15_000
    vi.setSystemTime(startAt)

    let rig!: ReturnType<typeof createPauseSweepRig>
    const router = seedClaudeAccounts(root, () => rig.settings())
    const home = { variable: 'CLAUDE_CONFIG_DIR' as const, path: router.accountHome('a') }
    rig = createPauseSweepRig('claude', (request) => hostAdapter.switch(request), {
      root,
      now: startAt,
      home,
      shellEnvironmentRevision: hostShellEnvironmentRevision
    })
    seedClaudeAccountDirs(router, root, rig.settings())
    const hostSelection = {
      accountMutationIdle: () => true,
      markAccountSignedOut: async () => {},
      selectHostAccountIfIdle: async () => {
        throw new Error('select failed')
      }
    } satisfies Pick<
      HostAccountSelectionService,
      'accountMutationIdle' | 'markAccountSignedOut' | 'selectHostAccountIfIdle'
    >
    const hostAdapter = createHostAutomaticSwitchAdapters({
      settings: rig.settings,
      isAgyHost: () => false,
      stateKey: (provider, extra) => rig.stateKey(provider, extra),
      cooldownKeys: (provider, at) => activeCooldownKeys(rig.settings(), provider, null, at),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: HostAutomaticSwitchAdapterDeps requires a class with private members; this test only exercises the three methods checked by satisfies above.
      hostAccountSelection: () => hostSelection as unknown as HostAccountSelectionService,
      usageRateLimits: () => null,
      structuredAgentLaunchEnv: () => ({}),
      launchHome: async () => home,
      hostLaunchHome: async () => home,
      resolveWorkspacePath: async () => root,
      requireStore: () => ({
        getSettings: rig.settings,
        updateSettings: rig.applySettings,
        flushPendingOrThrowAsync: async () => {}
      }),
      onAntigravityAccountSwitched: async () => ({}),
      terminalRuntime: emptyTerminalRuntime()
    }).get('claude')!

    for (let i = 0; i < 30; i += 1) {
      if (i > 0) {
        rig.advance(10_000)
        vi.setSystemTime(rig.now())
      }
      await rig.sweep()
      await waitForStartedShellProbes()
    }
    expect(rig.tries()).toBe(5)
    expect(count()).toBe(1)

    // A real recapture (e.g. from settings change or Refresh Agents) updates the revision and ends the pause.
    const revBefore = hostShellEnvironmentRevision()
    await captureHostShellEnvironment()
    expect(count()).toBe(2)
    expect(hostShellEnvironmentRevision()).toBeGreaterThan(revBefore)
    rig.advance(10_000)
    vi.setSystemTime(rig.now())
    await rig.sweep()
    expect(rig.tries()).toBe(6)
  },
  15_000
)

it.runIf(process.platform !== 'win32')(
  'waits for the first login-shell capture when none has finished yet so a shell-only API key stops as external',
  async () => {
    const t0 = 1_800_000_000_000
    vi.useFakeTimers({ toFake: ['Date'], now: t0 })
    const root = mkdtempSync(join(tmpdir(), 'orca-switch-shell-cold-'))
    const { shell, count } = writeCountingShell(root, 'ANTHROPIC_API_KEY=sk-shell-only\\0')
    vi.stubEnv('SHELL', shell)
    for (const name of CLAUDE_NON_SUBSCRIPTION_ENV) {
      vi.stubEnv(name, undefined)
    }
    onTestFinished(async () => {
      await waitForStartedShellProbes()
      vi.useRealTimers()
      vi.unstubAllEnvs()
      installClaudeProfileRouter(undefined)
      rmSync(root, { recursive: true, force: true })
    })

    let rig!: ReturnType<typeof createPauseSweepRig>
    const router = seedClaudeAccounts(root, () => rig.settings())
    const home = { variable: 'CLAUDE_CONFIG_DIR' as const, path: router.accountHome('a') }
    rig = createPauseSweepRig('claude', () => Promise.resolve(undefined), {
      root,
      now: t0,
      home
    })
    seedClaudeAccountDirs(router, root, rig.settings())
    let selected = 'a'
    const hostSelection = {
      accountMutationIdle: () => true,
      markAccountSignedOut: async () => {},
      selectHostAccountIfIdle: async (id: string, beforeCommit: (ok: () => boolean) => void) => {
        beforeCommit(() => true)
        selected = id
        rig.applySettings({
          activeClaudeManagedAccountId: id,
          activeClaudeManagedAccountIdsByRuntime: { host: id, wsl: {} }
        })
        return {
          accounts: [],
          activeAccountId: id,
          activeAccountIdsByRuntime: { host: id, wsl: {} }
        }
      }
    } satisfies Pick<
      HostAccountSelectionService,
      'accountMutationIdle' | 'markAccountSignedOut' | 'selectHostAccountIfIdle'
    >
    const hostAdapter = createHostAutomaticSwitchAdapters({
      settings: rig.settings,
      isAgyHost: () => false,
      stateKey: (provider, extra) => rig.stateKey(provider, extra),
      cooldownKeys: (provider, at) => activeCooldownKeys(rig.settings(), provider, null, at),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: HostAutomaticSwitchAdapterDeps requires a class with private members; this test only exercises the three methods checked by satisfies above.
      hostAccountSelection: () => hostSelection as unknown as HostAccountSelectionService,
      usageRateLimits: () => null,
      structuredAgentLaunchEnv: () => ({}),
      launchHome: async () => home,
      hostLaunchHome: async () => home,
      resolveWorkspacePath: async () => root,
      requireStore: () => ({
        getSettings: rig.settings,
        updateSettings: rig.applySettings,
        flushPendingOrThrowAsync: async () => {}
      }),
      onAntigravityAccountSwitched: async () => ({}),
      terminalRuntime: emptyTerminalRuntime()
    }).get('claude')!

    let stopped: AutomaticSwitchStop | undefined
    await hostAdapter.switch({
      provider: 'claude',
      hostId: 'local',
      cuts: [
        {
          id: 'chat',
          home,
          launchedAccountId: 'a',
          sourceProof: { kind: 'managed', accountId: 'a' },
          cut: { turnItemId: 't', turnEndedAt: t0 - 1, resetsAt: t0 + 3_600_000, chain: 0 }
        }
      ],
      isCurrent: () => true,
      commitAtCut: (_cut, run) => run(),
      stop: (reason) => {
        stopped ??= reason
        return undefined
      }
    })
    expect(stopped).toEqual({ external: new Set(['chat']) })
    expect(selected).toBe('a')
    expect(count()).toBe(1)
  }
)

it.runIf(process.platform !== 'win32')(
  'retries a failed login-shell read so a shell-only API key stops as external while repeated failures keep the 60s pause',
  async () => {
    const t0 = 1_800_000_000_000
    vi.useFakeTimers({ toFake: ['Date'], now: t0 })
    const rootRecover = mkdtempSync(join(tmpdir(), 'orca-switch-shell-retry-ok-'))
    const rootFail = mkdtempSync(join(tmpdir(), 'orca-switch-shell-retry-fail-'))
    for (const name of CLAUDE_NON_SUBSCRIPTION_ENV) {
      vi.stubEnv(name, undefined)
    }
    onTestFinished(async () => {
      await waitForStartedShellProbes()
      vi.useRealTimers()
      vi.unstubAllEnvs()
      installClaudeProfileRouter(undefined)
      rmSync(rootRecover, { recursive: true, force: true })
      rmSync(rootFail, { recursive: true, force: true })
    })

    // 1. First read fails; the key is only in the shell; the next attempt stops as external.
    const recoverShell = writeCountingShell(rootRecover, 'ANTHROPIC_API_KEY=sk-shell-only\\0', 1)
    vi.stubEnv('SHELL', recoverShell.shell)
    await hostShellEnvironment()
    expect(recoverShell.count()).toBe(1)
    const startAt = t0 + 15_000
    vi.setSystemTime(startAt)
    const stops: AutomaticSwitchStop[] = []
    let selectCalls = 0
    const recoverRig = createClaudeShellPauseRig(
      rootRecover,
      startAt,
      async () => {
        selectCalls += 1
        throw new Error('select failed')
      },
      (reason) => void stops.push(reason)
    )
    const revBefore = hostShellEnvironmentRevision()
    await recoverRig.sweep()
    await waitForStartedShellProbes()
    expect(hostShellEnvironmentRevision()).toBeGreaterThan(revBefore)
    expect(recoverShell.count()).toBe(2)
    recoverRig.advance(10_000)
    vi.setSystemTime(recoverRig.now())
    await recoverRig.sweep()
    expect(recoverShell.count()).toBe(2)
    expect(selectCalls).toBeLessThanOrEqual(1)
    expect(stops.at(-1)).toEqual({ external: new Set(['s1']) })

    // 2. A shell read that keeps failing never busts the 60s failure pause (still 5 tries in 5 min).
    const alwaysFail = writeCountingShell(rootFail, '', 999)
    vi.stubEnv('SHELL', alwaysFail.shell)
    vi.setSystemTime(t0)
    await hostShellEnvironment()
    expect(alwaysFail.count()).toBe(1)
    vi.setSystemTime(startAt)
    const failRig = createClaudeShellPauseRig(rootFail, startAt, async () => {
      throw new Error('select failed')
    })
    for (let i = 0; i < 30; i += 1) {
      if (i > 0) {
        failRig.advance(10_000)
        vi.setSystemTime(failRig.now())
      }
      await failRig.sweep()
      await waitForStartedShellProbes()
    }
    expect(failRig.tries()).toBe(5)
    expect(alwaysFail.count()).toBeGreaterThan(1)
  },
  15_000
)
