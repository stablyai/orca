import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '../persistence/loading-store/store'

const APP_VERSION = '1.4.321'
const realPlatform = process.platform
let root = ''

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'bun-aot-staged-'))
})

afterEach(async () => {
  setPlatform(realPlatform)
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

/** One app start: fresh modules, real cached policy files, and a bundled runtime on disk. */
async function boot(options: {
  platform?: NodeJS.Platform
  shared?: object
  staged?: string
  settings?: Record<string, unknown>
  jitDaemon?: boolean
}) {
  setPlatform(options.platform ?? 'darwin')
  vi.resetModules()
  const runtime = await import('../../shared/runtime/desktop-bun-aot-runtime')
  const download = await import('./bun-aot-runtime-download')
  const safety = await import('./bun-aot-runtime-early-safety')
  const health = await import('./bun-aot-runtime-health')
  const daemonLaunch = await import('../daemon/launch/daemon-launched-child-spawn')
  const relocation = await import('../daemon/launch/daemon-aot-runtime-relocation')
  const sidecarLaunch = await import('../computer/sidecar-transport/computer-sidecar-runtime-exec')
  runtime.setInstalledBunAotRuntimePath(null)
  runtime.setStagedBunAotHelperResolver(null)
  const bundled = download.bunAotRuntimeBundledPath(root)
  if (!bundled) {
    throw new Error('no bundled runtime path')
  }
  await mkdir(dirname(bundled), { recursive: true })
  await writeFile(bundled, 'runtime', { mode: 0o755 })
  await writeFile(`${bundled}.libsqlite3.dylib`, '')
  const { describeMacDaemonCopy } =
    await import('../daemon/executable-host/macos/macos-daemon-bundle')
  const { recordMacDaemonJitReady } =
    await import('../daemon/executable-host/macos/macos-daemon-jit-copy')
  const macCopy = join(root, 'daemon-host/macos/terminal-host-0')
  const isMac = process.platform === 'darwin'
  const jitDaemon = isMac ? describeMacDaemonCopy(macCopy, 'bun-jit').execPath : bundled
  if (isMac) {
    await mkdir(dirname(jitDaemon), { recursive: true })
    await (options.jitDaemon
      ? writeFile(jitDaemon, 'runtime', { mode: 0o755 })
      : rm(jitDaemon, { force: true }))
    if (options.jitDaemon) {
      await recordMacDaemonJitReady(macCopy, APP_VERSION)
    }
  }
  const helperApp = join(root, 'Orca Computer Use.app')
  await mkdir(helperApp, { recursive: true })
  vi.stubEnv('ORCA_COMPUTER_MACOS_HELPER_APP_PATH', helperApp)
  await writeFile(
    join(root, 'bun-aot-policy-v2-stable.json'),
    JSON.stringify({ revision: 1, rolloutPercent: 100, ...options.shared })
  )
  const stagedCache = join(root, 'bun-aot-staged-helpers-policy-stable.json')
  await (options.staged === undefined
    ? rm(stagedCache, { force: true })
    : writeFile(stagedCache, options.staged))
  const settings = { telemetry: { installId: 'install-a' }, ...options.settings }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: boot only reads settings.
  const store = { getSettings: () => settings } as unknown as Store
  await safety.runBunAotBootPreparation({
    state: safety.createInitialEarlyBunAotSafetyState(),
    store,
    userDataPath: root,
    appVersion: APP_VERSION,
    resourcesPath: root,
    isPackaged: true
  })
  return {
    bundled,
    jitDaemon,
    daemonRuntime: (entry: 'daemon-entry.js' | 'daemon-relay-entry.js') =>
      relocation.resolveDaemonBunAotRuntimePath(join(root, entry)),
    fail: health.recordBunAotFallback,
    shared: () => runtime.resolveDesktopBunAotRuntimePath(),
    daemon: () => runtime.resolveStagedHelperBunAotRuntimePath('macos-daemon'),
    sidecar: () => runtime.resolveStagedHelperBunAotRuntimePath('macos-computer-sidecar'),
    launchesOnBun: (entry: 'daemon-entry.js' | 'daemon-relay-entry.js') =>
      daemonLaunch.usesBunAotForDaemonChild({ forkEntryPath: join(root, entry) }),
    launchedSidecar: async () =>
      (await sidecarLaunch.resolveComputerSidecarRuntime())?.execPath ?? null
  }
}

const daemonAt = (entry: object): string =>
  JSON.stringify({ revision: 1, helpers: { 'macos-daemon': entry } })
const COMMITTED_POLICY = readFileSync('config/bun-aot-policy/staged-helpers/stable.json', 'utf8')
const OPT_IN = { experimentalBunAotRuntime: true }

describe('macOS daemon rollout switch', () => {
  it.each([
    ['no policy', undefined],
    ['an unreadable policy', '{'],
    ['a policy without its key', JSON.stringify({ revision: 1, helpers: {} })],
    ['the committed policy', COMMITTED_POLICY]
  ])('with %s, stays on Node for people who opted in, and only it', async (_name, staged) => {
    const app = await boot({ staged, settings: OPT_IN })
    expect(app.daemon()).toBeNull()
    expect(app.launchesOnBun('daemon-entry.js')).toBe(false)
    expect(app.sidecar()).toBe(app.bundled)
    expect(app.shared()).toBe(app.bundled)
  })

  it('widens one helper only, and never past the shared macOS percentage', async () => {
    const staged = daemonAt({ rolloutPercent: 100 })
    const enrolled = await boot({ staged })
    expect(enrolled.daemon()).toBe(enrolled.bundled)
    expect(enrolled.sidecar()).toBeNull()
    expect((await boot({ staged, shared: { rolloutPercent: 0 } })).daemon()).toBeNull()
  })

  it('obeys the shared kill switch and opt-out', async () => {
    const staged = daemonAt({ rolloutPercent: 100 })
    const killed = await boot({ staged, shared: { killSwitch: true }, settings: OPT_IN })
    expect(killed.daemon()).toBeNull()
    const optOut = { ...OPT_IN, experimentalBunAotRuntimeOptOut: true }
    expect((await boot({ staged, settings: optOut })).daemon()).toBeNull()
  })

  it('keeps its failures and the other helpers’ failures apart, across restarts', async () => {
    const first = await boot({ staged: daemonAt({ rolloutPercent: 0 }), settings: OPT_IN })
    first.fail('daemon', 'launchd_deadline')
    first.fail('daemon', 'launchd_deadline')
    expect(first.daemon()).toBeNull()
    expect(first.shared()).toBe(first.bundled)
    first.fail('scanner', 'ready_timeout')
    first.fail('scanner', 'ready_timeout')
    expect(first.shared()).toBeNull()
    expect(first.sidecar()).toBe(first.bundled)

    const { bunAotDisabledAfterFailureMarkerPath } = await import('./bun-aot-runtime-download')
    const { access } = await import('node:fs/promises')
    await vi.waitFor(async () => {
      await access(bunAotDisabledAfterFailureMarkerPath(root, APP_VERSION))
      await access(bunAotDisabledAfterFailureMarkerPath(root, APP_VERSION, 'macos-daemon'))
    })
    const second = await boot({ staged: daemonAt({ rolloutPercent: 0 }), settings: OPT_IN })
    expect(second.shared()).toBeNull()
    expect(second.daemon()).toBeNull()
    expect(second.sidecar()).toBe(second.bundled)
  })

  it.each(['linux', 'win32'] as const)(
    'leaves the shared breaker in charge of the %s daemon',
    async (platform) => {
      const app = await boot({ platform, staged: daemonAt({ killSwitch: true }) })
      expect(app.shared()).toBe(app.bundled)
      app.fail('daemon', 'launch_failed')
      app.fail('daemon', 'launch_failed')
      expect(app.shared()).toBeNull()
    }
  )
})

describe('Linux and Windows terminal daemon switch', () => {
  it.each(
    (['linux', 'win32'] as const).flatMap((platform) =>
      [
        ['no policy', undefined],
        ['an unreadable policy', '{'],
        ['a policy without its key', daemonAt({ rolloutPercent: 100 })],
        ['the committed policy', COMMITTED_POLICY]
      ].map(([name, staged]) => ({ platform, name, staged }))
    )
  )(
    'keeps the $platform daemon on Node with $name, though opted in and shared at 100%',
    async ({ platform, staged }) => {
      const app = await boot({ platform, staged, settings: OPT_IN })
      expect(app.launchesOnBun('daemon-entry.js')).toBe(false)
      expect(app.launchesOnBun('daemon-relay-entry.js')).toBe(true)
      expect(app.shared()).toBe(app.bundled)
    }
  )
})

describe('v2 terminal daemon switch', () => {
  const at100 = (helper: string): string =>
    JSON.stringify({ revision: 1, helpers: { [helper]: { rolloutPercent: 100 } } })
  const PLATFORMS = [
    { platform: 'linux', helper: 'linux-daemon-v2', oldHelper: 'terminal-daemon' },
    { platform: 'darwin', helper: 'macos-daemon-v2', oldHelper: 'macos-daemon' },
    { platform: 'win32', helper: 'windows-daemon-v2', oldHelper: 'terminal-daemon' }
  ] as const

  it.each(PLATFORMS)(
    'keeps the $platform daemon on Node until $helper itself is raised',
    async ({ platform, helper, oldHelper }) => {
      for (const staged of [undefined, COMMITTED_POLICY]) {
        const off = await boot({ platform, jitDaemon: true, staged, settings: OPT_IN })
        expect(off.daemonRuntime('daemon-entry.js')).toBeNull()
      }
      const old = await boot({ platform, jitDaemon: true, staged: at100(oldHelper) })
      expect(old.daemonRuntime('daemon-entry.js')).toBe(old.bundled)
      if (platform === 'darwin') {
        const notDownloaded = await boot({ platform, staged: at100(helper) })
        expect(notDownloaded.daemonRuntime('daemon-entry.js')).toBeNull()
      }
      const on = await boot({ platform, jitDaemon: true, staged: at100(helper) })
      expect(on.daemonRuntime('daemon-entry.js')).toBe(on.jitDaemon)
      expect(on.daemonRuntime('daemon-relay-entry.js')).toBe(
        platform === 'darwin' ? null : on.bundled
      )
    }
  )

  it('leaves orca serve on its earlier daemon', async () => {
    const argv = [...process.argv]
    process.argv.push('--serve')
    try {
      const staged = at100('linux-daemon-v2')
      const served = await boot({ platform: 'linux', staged })
      expect(served.daemonRuntime('daemon-entry.js')).toBeNull()
    } finally {
      process.argv = argv
    }
  })

  it('stops after its own failures without stopping the other helpers', async () => {
    const app = await boot({
      platform: 'linux',
      staged: at100('linux-daemon-v2')
    })
    app.fail('daemon', 'launch_failed')
    expect(app.daemonRuntime('daemon-entry.js')).toBe(app.jitDaemon)
    app.fail('jit_daemon', 'startup_timeout')
    expect(app.daemonRuntime('daemon-entry.js')).toBeNull()
    app.fail('scanner', 'ready_timeout')
    expect(app.shared()).toBe(app.bundled)
  })
})

describe('macOS computer-use sidecar rollout switch', () => {
  const sidecarAt = (rolloutPercent: number): string =>
    JSON.stringify({ revision: 1, helpers: { 'macos-computer-sidecar': { rolloutPercent } } })

  it.each([
    ['no policy', undefined],
    ['0%', sidecarAt(0)]
  ])('with %s, launches on Bun only for people who opted in', async (_name, staged) => {
    const enrolled = await boot({ staged })
    expect(enrolled.shared()).toBe(enrolled.bundled)
    expect(await enrolled.launchedSidecar()).toBeNull()
    const optedIn = await boot({ staged, settings: OPT_IN })
    expect(await optedIn.launchedSidecar()).toBe(optedIn.bundled)
  })

  it('launches on Bun without opting in once its own percentage is raised', async () => {
    const enrolled = await boot({ staged: sidecarAt(100) })
    expect(await enrolled.launchedSidecar()).toBe(enrolled.bundled)
  })
})
