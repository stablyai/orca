import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { platform, tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE } from '../../shared/agent-accounts/claude/claude-sign-in-link'
import { CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE } from '../../shared/agent-accounts/codex/codex-auth-errors'
import type { Store } from '../persistence/loading-store/store'
import { prepareClaudeSignInBrowser } from '../claude-accounts/sign-in/claude-sign-in-browser'
import { signInReason } from './sign-in-failure'
import { classifySignInError, signInError } from './account-sign-in-telemetry'
import { validate } from './validator'
import { initTelemetry, shutdownTelemetry, track } from './client'
import { AgyForeignCredentialAuthority } from '../antigravity/credentials/agy-launch-credential-authority'
import { CLAUDE_PASTED_CODE_REJECTED_MESSAGE } from '../claude-accounts/sign-in/claude-pasted-code-login'

type Captured = { event: string; properties: Record<string, unknown> }
let saveCodexLogin: ((home: string) => void) | undefined
let codexLoginHeld: PromiseWithResolvers<void> | undefined
let loginEnv: NodeJS.ProcessEnv | undefined
type AppServerNotif = (method: string, params: unknown) => void
const { captured, agyState, copyCompletion, appRoot } = vi.hoisted(() => {
  Object.assign(globalThis, {
    ORCA_BUILD_IDENTITY: 'stable',
    ORCA_POSTHOG_WRITE_KEY: 'phc_test_key'
  })
  const list: Captured[] = []
  const agy: { child: unknown } = { child: null }
  const copy: { error: string | null; success: boolean; startError?: Error } = {
    error: null,
    success: true
  }
  return { captured: list, agyState: agy, copyCompletion: copy, appRoot: { dir: '' } }
})

vi.mock('posthog-node', () => ({
  PostHog: class {
    optedOut = false
    capture(msg: Captured) {
      captured.push(msg)
    }
    optIn = () => Promise.resolve()
    optOut = () => Promise.resolve()
    on = () => () => {}
    flush = () => Promise.resolve()
    shutdown = () => Promise.resolve()
  }
}))
vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({
    getVersion: () => '1.5.0',
    isPackaged: () => false,
    getPath: () => appRoot.dir || tmpdir()
  }),
  hasAppEnvironment: () => true
}))
vi.mock('@orca/process-host', () => ({ spawnProcess: () => agyState.child }))
vi.mock('../codex-cli/command', () => ({
  resolveCodexCommandAsync: () => Promise.resolve('codex')
}))
vi.mock('../codex/app-server/codex-app-server-session', () => ({
  runCodexAppServerSession: async (
    opts: {
      env?: Record<string, string>
      envToDelete?: readonly string[]
      onNotification?: AppServerNotif
    },
    run: (rpc: { request: () => Promise<unknown>; signal?: AbortSignal }) => Promise<void>
  ) =>
    run({
      request: async () => {
        if (copyCompletion.startError) {
          throw copyCompletion.startError
        }
        const complete = () =>
          opts.onNotification?.('account/login/completed', {
            loginId: 'login-1',
            success: copyCompletion.success,
            error: copyCompletion.error
          })
        void (codexLoginHeld?.promise.then(complete) ?? setTimeout(complete, 0))
        if (opts.env?.CODEX_HOME) {
          saveCodexLogin?.(opts.env.CODEX_HOME)
        }
        loginEnv = resolveProviderChildEnv(opts, process.env)
        return { loginId: 'login-1', authUrl: 'https://auth.openai.com/oauth/authorize?x=1' }
      }
    })
}))

import { ClaudeAccountService } from '../claude-accounts/service'
import { HostAccountSignInFlows } from '../runtime/agent-session/environment/host-account-sign-in-flows'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import {
  buildCodexLoginProxyEnv,
  runCodexLoginSession
} from '../codex-accounts/login/codex-login-session'
import { createCodexAuthJson } from '../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { CodexAccountService } from '../codex-accounts/service'
import {
  antigravitySignInReleased,
  cancelAntigravityChatSignIn,
  readAntigravityChatSignInStatus,
  startAntigravityChatSignIn
} from '../antigravity/chat/antigravity-chat-sign-in'

const roots: string[] = []
const makeRoot = () => {
  const dir = mkdtempSync(join(tmpdir(), 'sign-in-telemetry-'))
  roots.push(dir)
  return dir
}
const nextTurn = () => new Promise<string>((resolve) => setImmediate(resolve, 'pending'))
const signInEvents = () => captured.filter((c) => c.event === 'account_sign_in_result')

function makeStore(optedIn: boolean | null, installId = 'install-sign-in-test'): Store {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/tmp'),
    telemetry: { installId, optedIn, existedBeforeTelemetryRelease: false }
  }
  const stub = {
    getSettings: () => settings,
    updateSettings: (patch: Partial<GlobalSettings>) => {
      settings = { ...settings, ...patch }
    },
    getActivityBarPosition: () => 'left',
    parts: {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements only the Store methods called by account services and telemetry.
  return stub as unknown as Store
}

function saveClaudeLogin(dir: string) {
  writeFileSync(
    join(dir, '.claude.json'),
    JSON.stringify({ oauthAccount: { emailAddress: 'a@x.test' } })
  )
  writeFileSync(
    join(dir, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 't', refreshToken: 'r' } })
  )
}

function makeClaudeService(
  store: Store,
  root: string,
  runLogin: ConstructorParameters<typeof ClaudeAccountService>[3],
  prepare?: () => Promise<void>
) {
  const folder = (id: string) => {
    const dir = join(root, id)
    mkdirSync(dir, { recursive: true })
    return { configDir: dir, readPath: dir }
  }
  const rateLimits = {
    evictInactiveClaudeCache: () => {},
    refreshForClaudeAccountChange: () => Promise.resolve()
  }
  const runtimeAuth = {
    getRuntimeConfigDir: () => root,
    prepareAccountFolder: async (id: string) => {
      await prepare?.()
      return folder(id)
    },
    removeAccountFolder: async () => {},
    syncForCurrentSelection: async () => ({ outcome: 'moved' as const }),
    router: {
      userHome: root,
      userConfigDir: () => root,
      accountHome: (id: string) => join(root, id),
      systemDefaultHome: () => root,
      systemDefaultLoginAsync: async () => null,
      coveredBySystemDefault: () => false
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake boundaries for ClaudeAccountService tests.
  return new ClaudeAccountService(store, rateLimits as never, runtimeAuth as never, runLogin)
}

function makeCodexService(
  store: Store,
  resolveBase?: ConstructorParameters<typeof CodexAccountService>[4]
) {
  const rateLimits = { refreshForCodexAccountChange: async () => {} }
  const runtimeHome = {
    clearLastWrittenAuthJson: () => {},
    syncForCurrentSelection: () => {},
    whenRunningAccountHistoryPassEnds: async () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake boundaries for CodexAccountService copy-link test.
  const fixtures = [store, rateLimits as never, runtimeHome as never] as const
  return new CodexAccountService(...fixtures, undefined, resolveBase)
}

const fakeAgyChild = () =>
  Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill: vi.fn()
  })

describe('account_sign_in_result telemetry', () => {
  beforeEach(async () => {
    for (const envVar of [
      'DO_NOT_TRACK',
      'ORCA_TELEMETRY_DISABLED',
      'CI',
      'GITHUB_ACTIONS',
      'GITLAB_CI',
      'CIRCLECI',
      'TRAVIS',
      'BUILDKITE',
      'JENKINS_URL',
      'TEAMCITY_VERSION'
    ]) {
      vi.stubEnv(envVar, undefined)
    }
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    captured.length = 0
    const starts: (() => void)[] = []
    initTelemetry(makeStore(true), (fn) => {
      starts.push(fn)
      return () => {}
    })
    starts[0]?.()
    await Promise.resolve()
    await Promise.resolve()
  })

  afterEach(async () => {
    vi.useRealTimers()
    await antigravitySignInReleased()
    await shutdownTelemetry()
    roots.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('keeps chat limit, attempt and continuation events together across launches', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99)
    for (const [installId, rates] of [
      ['install-26', [0.1, 0.1, 0.1, undefined]],
      ['install-0', [undefined]],
      ['install-26', [0.1, 0.1, 0.1, undefined]]
    ] as const) {
      await shutdownTelemetry()
      captured.length = 0
      initTelemetry(makeStore(true, installId), () => () => {})
      const common = { provider: 'codex', surface: 'chat' } as const
      track('automatic_account_switch_limit_reached', {
        ...common,
        runtime: 'local',
        automatic_switching_enabled: true
      })
      track('automatic_account_switch_attempt', {
        ...common,
        outcome: 'moved',
        onward: false,
        hop: 1,
        runtime: 'local'
      })
      track('automatic_account_switch_continued', { ...common, hop: 1, result: 'limit_again' })
      track('automatic_account_switch_continued', {
        ...common,
        surface: 'terminal',
        hop: 1,
        result: 'limit_again'
      })
      await shutdownTelemetry()
      expect(
        captured
          .filter(({ event }) => event.startsWith('automatic_account_switch_'))
          .map(({ properties }) => properties.sample_rate)
      ).toEqual(rates)
    }
  })

  it('validates schema and classifies by code/type without reading free text', () => {
    const valid = {
      provider: 'claude',
      kind: 'add',
      way: 'browser',
      result: 'ok',
      runtime: 'local'
    }
    expect(validate('account_sign_in_result', valid).ok).toBe(true)
    expect(validate('account_sign_in_result', { ...valid, email: 'a@b.com' }).ok).toBe(false)
    const failed = { ...valid, result: 'error' }
    expect(validate('account_sign_in_result', failed).ok).toBe(true)
    expect(validate('account_sign_in_result', { ...failed, reason: 'cli_missing' }).ok).toBe(true)
    expect(validate('account_sign_in_result', { ...failed, reason: 'a@b.com' }).ok).toBe(false)
    expect(validate('account_sign_in_result', { ...valid, reason: 'unknown' }).ok).toBe(false)
    const attempt = {
      provider: 'antigravity',
      surface: 'chat',
      outcome: 'moved',
      onward: true,
      hop: 2,
      runtime: 'local'
    } as const
    expect(
      validate('automatic_account_switch_attempt', {
        ...attempt,
        onward: false,
        onward_cause: 'model-unavailable'
      }).ok
    ).toBe(false)
    expect(
      validate('automatic_account_switch_attempt', { ...attempt, onward_cause: 'bad-cause' }).ok
    ).toBe(false)
    expect(
      validate('automatic_account_switch_continued', {
        provider: 'antigravity',
        surface: 'chat',
        hop: 2,
        onward_cause: 'free text',
        result: 'limit_again'
      }).ok
    ).toBe(false)

    const appTimeout = Object.assign(new Error('x'), { name: 'CodexAppServerTimeoutError' })
    const cases: [unknown, boolean, string | null | undefined, string][] = [
      [new Error(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE), false, null, 'closed_early'],
      [new Error(CODEX_SIGN_IN_CLOSED_EARLY_MESSAGE), false, null, 'closed_early'],
      [signInError('reworded', 'refused'), false, null, 'refused'],
      [new Error(CLAUDE_PASTED_CODE_REJECTED_MESSAGE), false, null, 'refused'],
      [new AgyForeignCredentialAuthority(), false, null, 'refused'],
      [signInError('reworded', 'timeout'), false, null, 'timeout'],
      [appTimeout, false, null, 'timeout'],
      [new Error('Claude sign-in was cancelled.'), false, 'noPrompt', 'timeout'],
      [new Error('Claude sign-in was cancelled.'), false, 'silent', 'timeout'],
      [new Error('Claude sign-in was cancelled.'), false, 'cancelled', 'cancelled'],
      [new Error('Claude sign-in was cancelled.'), true, 'cancelled', 'replaced'],
      [new Error('Codex login failed: operation timed out'), false, null, 'error'],
      [new Error('You signed in as someone else'), false, null, 'error']
    ]
    for (const [err, replaced, stopped, expected] of cases) {
      expect(classifySignInError(err, replaced, stopped)).toBe(expected)
    }
  })

  it.each(['queued', 'preparing'])(
    'cancels early Claude Add while %s and allows retry',
    async (phase) => {
      const started = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const homes: string[] = []
      const claude = makeClaudeService(
        makeStore(true),
        makeRoot(),
        async (_, folder) => {
          homes.push(folder.windowsPath)
          saveClaudeLogin(folder.windowsPath)
          return ''
        },
        () => {
          started.resolve()
          return release.promise
        }
      )
      const first = claude.addAccount()
      if (phase === 'preparing') {
        await started.promise
      }
      const accepted = claude.cancelPendingLogin()
      release.resolve()
      const retry = claude.addAccount()
      const results = await Promise.allSettled([first, retry])
      expect(accepted).toBe(true)
      expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled'])
      expect(homes).toHaveLength(1)
      expect(signInEvents().map((e) => e.properties.result)).toEqual(['cancelled', 'ok'])
    }
  )

  it('cancels early Codex Add, and quit does not wait for a retry already written', async () => {
    appRoot.dir = makeRoot()
    vi.stubEnv('HOME', appRoot.dir)
    vi.stubEnv('USERPROFILE', appRoot.dir)
    const homes: string[] = []
    saveCodexLogin = (home) => {
      homes.push(home)
      writeFileSync(join(home, 'auth.json'), createCodexAuthJson('a@x.test', 'A', 'r'))
    }
    onTestFinished(() => {
      saveCodexLogin = codexLoginHeld = undefined
    })
    copyCompletion.success = true
    const held = (codexLoginHeld = Promise.withResolvers<void>())
    const codex = makeCodexService(makeStore(true))
    const first = codex.addAccount({ copyLink: true })
    const accepted = codex.cancelPendingLogin()
    const quits: Promise<string>[] = []
    codex.onPendingLoginUrlChanged(() => {
      quits.push(Promise.race([codex.stopSignIn().then(() => 'stopped'), nextTurn()]))
      void quits[0].then(() => held.resolve())
    })
    const retry = codex.addAccount({ copyLink: true })
    const results = await Promise.allSettled([first, retry])
    expect(await quits[0]).toBe('stopped')
    expect(accepted).toBe(true)
    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled'])
    expect(homes).toHaveLength(1)
    expect(signInEvents().map((e) => e.properties.result)).toEqual(['cancelled', 'ok'])
  })

  it('waits at quit until a cancelled login has ended, but not for setup', async () => {
    const gate = () => Promise.withResolvers<void>()
    const [setup, started, aborted, ended] = [gate(), gate(), gate(), gate()]
    const runLogin: ConstructorParameters<typeof ClaudeAccountService>[3] = async (...args) => {
      args[3]?.signal?.addEventListener('abort', () => aborted.resolve())
      started.resolve()
      await ended.promise
      throw new Error('Claude sign-in was cancelled.')
    }
    const claude = makeClaudeService(makeStore(true), makeRoot(), runLogin, () => setup.promise)
    const preparing = claude.addAccount()
    await claude.stopSignIn()
    setup.resolve()
    await expect(preparing).rejects.toThrow('cancelled')
    const running = claude.addAccount()
    await started.promise
    // The second call finds the cancel already accepted, as after a person's own Cancel.
    const stopping = Promise.race([claude.stopSignIn(), claude.stopSignIn()]).then(() => 'stopped')
    await aborted.promise
    expect(await Promise.race([stopping, nextTurn()])).toBe('pending')
    ended.resolve()
    expect(await stopping).toBe('stopped')
    await expect(running).rejects.toThrow('cancelled')
  })

  it('drives ClaudeAccountService and HostAccountSignInFlows through all outcomes once each', async () => {
    const root = makeRoot()
    const store = makeStore(true)
    let nextRun: (
      dir: string,
      signal?: AbortSignal,
      onStdout?: (chunk: string) => void
    ) => Promise<string> = async (dir) => {
      saveClaudeLogin(dir)
      return ''
    }
    const claude = makeClaudeService(store, root, (_args, cfg, _t, opts) =>
      nextRun(cfg.windowsPath, opts?.signal, opts?.onStdout)
    )

    // ok + selectAccount emits nothing + duplicate add is refused
    const added = await claude.addAccount({ runtime: 'host' })
    const accountId = added.accounts[0]!.id
    await claude.selectAccount(accountId)
    await expect(claude.addAccount({ runtime: 'host' })).rejects.toThrow()

    // closed_early + timeout on reauthenticate (copy_link)
    nextRun = async () => {
      throw signInError(CLAUDE_SIGN_IN_CLOSED_EARLY_MESSAGE, 'closed_early')
    }
    await expect(claude.reauthenticateAccount(accountId, true)).rejects.toThrow()
    nextRun = async () => {
      throw signInError('took too long', 'timeout')
    }
    await expect(claude.reauthenticateAccount(accountId)).rejects.toThrow()

    // cancelled vs replaced (desktop supersede) + generic error
    let abortPending: (() => void) | null = null
    const waitAbort = (signal?: AbortSignal) =>
      new Promise<string>((_res, rej) => {
        const stop = () => rej(new Error('Claude sign-in was cancelled.'))
        abortPending = stop
        signal?.addEventListener('abort', stop, { once: true })
      })
    nextRun = (_d, sig) => waitAbort(sig)
    const cancelledP = claude.addAccount()
    await vi.waitFor(() => expect(abortPending).not.toBeNull())
    claude.cancelPendingLogin()
    await expect(cancelledP).rejects.toThrow()

    abortPending = null
    nextRun = (_d, sig) => waitAbort(sig)
    const firstP = claude.addAccount()
    await vi.waitFor(() => expect(abortPending).not.toBeNull())
    nextRun = async () => {
      throw new Error('Claude command exited with code 1.')
    }
    const secondP = claude.addAccount()
    await expect(firstP).rejects.toThrow()
    await expect(secondP).rejects.toThrow()

    // Remote takeover via real HostAccountSignInFlows (>60s silence) emits replaced, not cancelled
    vi.useFakeTimers()
    const flows = new HostAccountSignInFlows(
      async (_p, channel, id) => ({ claude: await claude.signInWithPastedCode(channel, id) }),
      'linux'
    )
    const prompted = Promise.withResolvers<void>()
    nextRun = (_d, sig, onStdout) => {
      onStdout?.('https://claude.ai/oauth/authorize?client_id=1 \n')
      prompted.resolve()
      return waitAbort(sig)
    }
    const f1 = flows.start('phone-1', 'claude')
    await prompted.promise
    await vi.advanceTimersByTimeAsync(61_000)
    nextRun = async () => {
      throw new Error('boom')
    }
    const f2 = flows.start('phone-1', 'claude', accountId)
    vi.useRealTimers()
    await vi.waitFor(() => expect(signInEvents().length).toBe(9))
    expect(f1.flowId).not.toBe(f2.flowId)

    expect(signInEvents().map((e) => e.properties)).toEqual([
      expect.objectContaining({
        provider: 'claude',
        kind: 'add',
        way: 'browser',
        result: 'ok',
        runtime: 'local',
        platform: platform()
      }),
      expect.objectContaining({
        provider: 'claude',
        kind: 'add',
        way: 'browser',
        result: 'refused'
      }),
      expect.objectContaining({
        provider: 'claude',
        kind: 'sign_in_again',
        way: 'copy_link',
        result: 'closed_early'
      }),
      expect.objectContaining({
        provider: 'claude',
        kind: 'sign_in_again',
        way: 'browser',
        result: 'timeout'
      }),
      expect.objectContaining({
        provider: 'claude',
        kind: 'add',
        way: 'browser',
        result: 'cancelled'
      }),
      expect.objectContaining({
        provider: 'claude',
        kind: 'add',
        way: 'browser',
        result: 'replaced'
      }),
      expect.objectContaining({ provider: 'claude', kind: 'add', way: 'browser', result: 'error' }),
      expect.objectContaining({
        provider: 'claude',
        kind: 'add',
        way: 'pasted_code',
        result: 'replaced'
      }),
      expect.objectContaining({
        provider: 'claude',
        kind: 'sign_in_again',
        way: 'pasted_code',
        result: 'error'
      })
    ])
  })

  it('distinguishes failure to write the browser helper from failure to receive a link', async () => {
    const folder = { windowsPath: join(makeRoot(), 'missing'), linuxPath: null, wslDistro: null }
    const failure = await prepareClaudeSignInBrowser(folder).catch((error: unknown) => error)
    expect(signInReason(failure)).toBe('storage')
  })

  it.each([false, true])('isolates shell networking for Codex copyLink=%s', async (copyLink) => {
    loginEnv = undefined
    vi.stubEnv('OPENAI_API_KEY', undefined)
    vi.stubEnv('CODEX_CA_CERTIFICATE', '/stale')
    const network = {
      HTTP_PROXY: 'http://shell.test:3128',
      HTTPS_PROXY: 'http://shell.test:3128',
      https_proxy: 'http://shell.test:3128',
      all_proxy: 'http://fallback.test:3128',
      no_proxy: 'internal.test',
      http_proxy: 'http://shell.test:3128',
      NO_PROXY: 'internal.test',
      ALL_PROXY: 'http://fallback.test:3128',
      SSL_CERT_DIR: '/certs',
      SSL_CERT_FILE: '/ca',
      NODE_EXTRA_CA_CERTS: '/extra',
      CODEX_CA_CERTIFICATE: '/codex-ca'
    }
    copyCompletion.success = true
    const login = runCodexLoginSession(makeRoot(), {
      copyLink,
      wslCommand: 'wsl.exe',
      proxyEnv: buildCodexLoginProxyEnv({ httpProxyUrl: 'socks5://proxy.test:1080' }),
      resolveBaseEnvironment: async () => ({ ...network, OPENAI_API_KEY: 'shell-secret' }),
      spawn: ({ env }) => {
        loginEnv = env
        throw new Error('fixture')
      },
      killProcessTree() {},
      setCancel() {},
      onAuthUrl() {}
    })
    await (copyLink ? login : expect(login).rejects.toThrow('fixture'))
    expect(loginEnv).toMatchObject(network)
    expect(loginEnv).not.toHaveProperty('OPENAI_API_KEY')
  })

  it('cancels a Codex shell wait without starting either login path', async () => {
    loginEnv = undefined
    const waiting = Promise.withResolvers<void>()
    let cancel = () => false
    const login = runCodexLoginSession(makeRoot(), {
      copyLink: true,
      wslCommand: 'wsl.exe',
      proxyEnv: {},
      resolveBaseEnvironment: () => {
        waiting.resolve()
        return new Promise(() => {})
      },
      spawn: () => {
        throw new Error('unexpected login')
      },
      killProcessTree() {},
      setCancel(fn) {
        cancel = fn
      },
      onAuthUrl() {}
    })
    await Promise.race([waiting.promise, login])
    expect(cancel()).toBe(true)
    await expect(login).rejects.toThrow('Codex sign-in was cancelled.')
    expect(loginEnv).toBeUndefined()
  })

  it('keeps copy-link failures and pinned provider details private', async () => {
    const store = makeStore(true)
    appRoot.dir = makeRoot()
    vi.stubEnv('HOME', appRoot.dir)
    vi.stubEnv('USERPROFILE', appRoot.dir)
    copyCompletion.success = false
    for (const scheme of ['socks', 'socks4', 'socks5']) {
      expect(buildCodexLoginProxyEnv({ httpProxyUrl: `${scheme}://proxy.test:1080` })).toEqual({})
    }
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.stubEnv('Ssl_Cert_File', '/stale')
    vi.stubEnv('HTTPS_PROXY', 'http://inherited.test')
    vi.stubEnv('NO_PROXY', '*')
    onTestFinished(() => {
      expect(loginEnv).not.toHaveProperty('Ssl_Cert_File')
      expect(loginEnv?.CODEX_CA_CERTIFICATE).toBe('/codex-ca')
      expect(loginEnv?.HTTPS_PROXY === store.getSettings().httpProxyUrl).toBe(true)
      expect(loginEnv?.NO_PROXY).toBe('internal.test,example.test,localhost,127.0.0.1,::1')
      expect(JSON.stringify(signInEvents()).includes('proxy-secret')).toBe(false)
    })
    store.updateSettings({
      httpProxyUrl: 'http://user:proxy-secret@proxy.test:3128',
      httpProxyBypassRules: 'internal.test;example.test'
    })
    const resolveBase = async () => ({
      Https_Proxy: 'http://shell.test',
      NO_PROXY: '*',
      Codex_Ca_Certificate: '/codex-ca'
    })
    const codex = makeCodexService(store, resolveBase)
    const startFailures = [
      [{ syscall: 'write', code: 'EPIPE' }, 'process_exit'],
      [{ syscall: 'read', code: 'ECONNRESET' }, 'process_exit'],
      [{ providerLaunchFailed: true, code: 'EACCES', path: 'codex' }, 'cli_unrunnable'],
      [{ providerLaunchFailed: true, code: 'ENOENT', path: 'launcher' }, 'unknown']
    ] as const
    for (const [failure, reason] of startFailures) {
      copyCompletion.startError = Object.assign(new Error(failure.code), failure)
      await expect(codex.addAccount({ copyLink: true })).rejects.toThrow(failure.code)
      expect.soft(signInEvents().at(-1)!.properties.reason).toBe(reason)
    }
    delete copyCompletion.startError
    const cases = [
      ['OAuth callback returned access_denied', 'refused', undefined],
      ['Login server error: Login cancelled', 'error', 'taken_over'],
      ['Login server error: ECONNRESET https://example.invalid?code=private', 'error', 'network'],
      ['Login server error: Port 127.0.0.1:1457 is already in use', 'error', 'callback_busy'],
      [
        'Login server error: Sign-in completed but credentials could not be saved locally.',
        'error',
        'unknown'
      ],
      ['private@example.invalid', 'error', 'unknown'],
      [
        'Login server error: Token exchange failed: error sending request for url (https://example.invalid)',
        'error',
        'network'
      ],
      ['ChatGPT login is disabled. Use API key login instead.', 'error', 'config_blocked']
    ] as const
    for (const [detail, result, reason] of cases) {
      copyCompletion.error = detail
      await expect(codex.addAccount({ copyLink: true })).rejects.toThrow('Codex sign-in failed.')
      expect(signInEvents().at(-1)!.properties).toMatchObject({
        provider: 'codex',
        kind: 'add',
        way: 'copy_link',
        result,
        runtime: 'local'
      })
      const properties = signInEvents().at(-1)!.properties
      expect.soft(properties.reason).toBe(reason)
      expect(JSON.stringify(properties)).not.toContain(detail)
    }
    mkdirSync(join(appRoot.dir, '.codex'), { recursive: true })
    writeFileSync(join(appRoot.dir, '.codex', 'config.toml'), 'model_provider = "private-provider"')
    await expect(codex.addAccount({ copyLink: true })).rejects.toThrow()
    expect(signInEvents().at(-1)!.properties).toMatchObject({
      result: 'error',
      reason: 'config_blocked'
    })
    expect(JSON.stringify(signInEvents().at(-1))).not.toContain('private-provider')
    appRoot.dir = makeRoot()
    writeFileSync(join(appRoot.dir, 'codex-accounts'), '')
    await expect(codex.addAccount({ copyLink: true })).rejects.toThrow()
    expect(signInEvents().at(-1)!.properties.reason).toBe('storage')
    expect(signInEvents()).toHaveLength(cases.length + startFailures.length + 2)
  })

  it('drives startAntigravityChatSignIn through save outcomes, signInAgain, settings change, refusal, and cancel', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const runAgy = async (
      host: Parameters<typeof startAntigravityChatSignIn>[0],
      onChild: (child: ReturnType<typeof fakeAgyChild>, flowId: string) => Promise<void> | void,
      signInAgain = false
    ) => {
      await antigravitySignInReleased()
      const child = fakeAgyChild()
      agyState.child = child
      const { flowId } = startAntigravityChatSignIn(host, 'owner', 'changeAccount', signInAgain)
      await onChild(child, flowId)
      await antigravitySignInReleased()
    }

    // 1. ok only after signedIn resolves (even past the 5m deadline), and signInAgain -> sign_in_again
    const saveStarted = Promise.withResolvers<void>()
    const saveGate = Promise.withResolvers<void>()
    vi.useFakeTimers()
    await runAgy(
      {
        agy: async () => ({ command: 'agy', env: {} }),
        signedIn: () => {
          saveStarted.resolve()
          return saveGate.promise
        }
      },
      async (child) => {
        await Promise.resolve()
        await Promise.resolve()
        child.emit('close', 0, null)
        await saveStarted.promise
        expect(readAntigravityChatSignInStatus('owner').flow?.phase).toBe('signedIn')
        await vi.advanceTimersByTimeAsync(305_000)
        expect(signInEvents()).toHaveLength(0)
        saveGate.resolve()
      },
      true
    )
    vi.useRealTimers()

    // 2. failed watch restart -> screen stays signedIn, telemetry emits error
    await runAgy(
      {
        agy: async () => ({ command: 'agy', env: {} }),
        signedIn: async () => {
          throw new Error('watch restart failed')
        }
      },
      async (child) => {
        await vi.waitFor(() =>
          expect(readAntigravityChatSignInStatus('owner').flow?.phase).toBe('starting')
        )
        child.emit('close', 0, null)
      }
    )
    expect(readAntigravityChatSignInStatus('owner').flow?.phase).toBe('signedIn')

    // 3. beforeSignedIn returns false (launch settings changed) -> screen cancelled, telemetry error
    await runAgy(
      {
        agy: async () => ({ command: 'agy', env: {} }),
        beforeSignedIn: () => false,
        signedIn: vi.fn()
      },
      async (child) => {
        await vi.waitFor(() =>
          expect(readAntigravityChatSignInStatus('owner').flow?.phase).toBe('starting')
        )
        child.emit('close', 0, null)
      }
    )
    expect(readAntigravityChatSignInStatus('owner').flow?.phase).toBe('cancelled')

    // 4. provider refusal (SUBSCRIPTION_REQUIRED) -> refused (and refused not leaked to state)
    await runAgy(
      { agy: async () => ({ command: 'agy', env: {} }), signedIn: vi.fn() },
      async (child) => {
        await vi.waitFor(() =>
          expect(readAntigravityChatSignInStatus('owner').flow?.phase).toBe('starting')
        )
        child.stderr.write('Error: SUBSCRIPTION_REQUIRED\n')
        child.emit('close', 1, null)
      }
    )
    expect('refused' in (readAntigravityChatSignInStatus('owner').flow ?? {})).toBe(false)

    // 5. user cancel -> cancelled
    await runAgy(
      { agy: async () => ({ command: 'agy', env: {} }), signedIn: vi.fn() },
      async (child, flowId) => {
        await vi.waitFor(() =>
          expect(readAntigravityChatSignInStatus('owner').flow?.phase).toBe('starting')
        )
        const p = cancelAntigravityChatSignIn('owner', flowId)
        child.emit('close', null, 'SIGTERM')
        await p
      }
    )

    const agyAdd = { provider: 'antigravity', kind: 'add' }
    expect(signInEvents().map((e) => e.properties)).toEqual([
      expect.objectContaining({
        provider: 'antigravity',
        kind: 'sign_in_again',
        way: 'pasted_code',
        result: 'ok',
        runtime: 'local'
      }),
      expect.objectContaining({ ...agyAdd, result: 'error', reason: 'save_failed' }),
      expect.objectContaining({ provider: 'antigravity', kind: 'add', result: 'error' }),
      expect.objectContaining({ ...agyAdd, result: 'refused', reason: 'subscription_required' }),
      expect.objectContaining({ provider: 'antigravity', kind: 'add', result: 'cancelled' })
    ])
  })
})
