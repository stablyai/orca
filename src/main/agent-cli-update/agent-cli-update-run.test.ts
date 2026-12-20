import { mkdtempSync, rmSync } from 'node:fs'
import { access, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { npmProgNodeShim } from '../../packages/process-host/src/__fixtures__/windows-cmd-shim-bodies'
import {
  quoteCmdDoubleQuoted,
  quotePosixShellUnlessPlain
} from '../../shared/shell/launch/shell-argument-quoting'
import {
  announceAgentCliUpdatesFinished,
  onAgentCliUpdateFinished
} from './agent-cli-update-events'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

const {
  expire,
  findOwnAgentCli,
  getProfileUserDataPath,
  invalidateAgentCliReleaseCache,
  latestAgentCliRelease,
  readAgentCliVersion,
  readSplitModelsNeedingCliUpdate,
  refreshModelRequirementsOnDemand,
  runProcess
} = vi.hoisted(() => ({
  expire: vi.fn(),
  findOwnAgentCli: vi.fn(),
  getProfileUserDataPath: vi.fn(),
  invalidateAgentCliReleaseCache: vi.fn(),
  latestAgentCliRelease: vi.fn(),
  readAgentCliVersion: vi.fn(),
  readSplitModelsNeedingCliUpdate: vi.fn(),
  refreshModelRequirementsOnDemand: vi.fn(),
  runProcess: vi.fn()
}))

vi.mock('@orca/process-host', () => ({
  runProcess,
  spawnProcess: () => ({ pid: 123, once: vi.fn() })
}))
vi.mock('../orca-profiles/profile-storage-paths', () => ({ getProfileUserDataPath }))
vi.mock('./agent-cli-own-install', async (importOriginal) => ({
  ...(await importOriginal<typeof AgentCliOwnInstall>()),
  findOwnAgentCli
}))
vi.mock('../agent-launch/preflight/agent-cli-version-probe', () => ({ readAgentCliVersion }))
// The launcher file stays put while the version behind it changes.
vi.mock('../native-chat/agent-model-catalog/agent-model-catalog-input-stamp', () => ({
  agentModelCatalogInputStamp: async () => 'launcher'
}))
vi.mock('../native-chat/agent-model-catalog/agent-model-catalog-store', () => ({
  agentModelCatalogStore: { expireLaunchScopes: expire }
}))
vi.mock('./agent-cli-latest-release', () => ({
  invalidateAgentCliReleaseCache,
  latestAgentCliRelease
}))
vi.mock('./agent-cli-model-requirements', () => ({
  readSplitModelsNeedingCliUpdate,
  refreshModelRequirementsOnDemand
}))

import type * as AgentCliOwnInstall from './agent-cli-own-install'
import { checkAgentCliUpdates, runAgentCliUpdate } from './agent-cli-update-service'
import type { AgentCliReleaseSource } from './agent-cli-latest-release'
import { AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY } from '../../shared/agent-launch/installation/agent-cli-update'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { RuntimeClientCapabilities } from '../runtime/rpc/callers/runtime-client-capabilities'
import type { RpcContext } from '../runtime/rpc/core'
import { AGENT_CLI_UPDATE_METHODS } from '../runtime/rpc/methods/host-management/agent-cli-update'

const cliAt = (program: string) => ({
  program,
  realPath: program,
  env: {},
  command: 'claude',
  version: { prefixArgs: [], env: {} }
})

// The CLIs on disk and the one a new chat finds; the updater changes them as a real one would.
let onDisk = new Map<string, string>()
let found = ''
let update = () => {}

beforeEach(() => {
  vi.resetAllMocks()
  getProfileUserDataPath.mockImplementation(() => {
    throw new Error('userData unset')
  })
  findOwnAgentCli.mockImplementation(async () => cliAt(found))
  readAgentCliVersion.mockImplementation(async ({ program }: { program: string }) => ({
    version: onDisk.get(program) ?? null
  }))
  runProcess.mockImplementation(async (spec) => {
    spec.launch(spec)
    update()
    return { code: 0, stdout: '', stderr: '', timedOut: false }
  })
  latestAgentCliRelease.mockResolvedValue('2.0.0')
  readSplitModelsNeedingCliUpdate.mockResolvedValue({ reachable: [], channelLagged: [] })
  refreshModelRequirementsOnDemand.mockResolvedValue({ list: { models: [] }, changed: false })
})

describe('runAgentCliUpdate', () => {
  it('keeps npm Claude current while the native release leads npm latest', async () => {
    found = '/nvm/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe'
    onDisk = new Map([[found, '2.1.337']])
    update = () => {}
    latestAgentCliRelease.mockImplementation(async (source: AgentCliReleaseSource) =>
      source.kind === 'claude-npm' ? '2.1.337' : '2.1.339'
    )

    expect(await checkAgentCliUpdates({}, ['claude'])).toEqual({
      updates: [],
      current: ['claude']
    })
    expect(await runAgentCliUpdate('claude', {})).toEqual({ ok: true })

    found = '/native/claude/versions/2.1.337'
    onDisk.set(found, '2.1.337')
    expect(await checkAgentCliUpdates({}, ['claude'])).toMatchObject({
      updates: [{ agent: 'claude', installedVersion: '2.1.337', latestVersion: '2.1.339' }],
      current: []
    })
  })

  it('reads the CLI a new chat finds once the update moved it', async () => {
    onDisk = new Map([['/old/bin/claude', '1.0.0']])
    found = '/old/bin/claude'
    update = () => {
      onDisk.set('/new/bin/claude', '2.0.0')
      found = '/new/bin/claude'
    }

    expect(await runAgentCliUpdate('claude', {})).toEqual({ ok: true })
  })

  it('answers checks while an update runs, and reads its CLI again only once it ends', async () => {
    findOwnAgentCli.mockImplementation(async (agent) => cliAt(`/gate/${agent}`))
    onDisk = new Map([
      ['/gate/codebuddy', '1.0.0'],
      ['/gate/goose', '1.0.0']
    ])
    const both = ['goose', 'codebuddy']
    const offered = (agent: string) => expect.objectContaining({ agent, installedVersion: '1.0.0' })
    const holdNextLookup = () => {
      const asked = Promise.withResolvers<void>()
      const answer = Promise.withResolvers<string>()
      latestAgentCliRelease.mockImplementationOnce(() => {
        asked.resolve()
        return answer.promise
      })
      return { asked: asked.promise, answer: () => answer.resolve('2.0.0') }
    }
    let finish = () => {}
    // A failure here must not keep its installer slot from the next test.
    onTestFinished(() => finish())
    runProcess.mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      onDisk.set('/gate/codebuddy', '2.0.0')
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    })

    // The update waits for a read of its CLI that is already out.
    const first = holdNextLookup()
    const before = checkAgentCliUpdates({}, ['codebuddy'])
    await first.asked
    const run = runAgentCliUpdate('codebuddy', {})
    await new Promise((resolve) => setImmediate(resolve))
    expect(runProcess).not.toHaveBeenCalled()
    first.answer()
    expect(await before).toEqual({ updates: [offered('codebuddy')], current: [] })
    await vi.waitFor(() => expect(runProcess).toHaveBeenCalledOnce())

    findOwnAgentCli.mockClear()
    expect(await checkAgentCliUpdates({}, both)).toEqual({
      updates: [offered('goose'), offered('codebuddy')],
      current: []
    })
    expect(findOwnAgentCli).not.toHaveBeenCalledWith('codebuddy', {})

    // Still out for Goose's release when CodeBuddy's update ends.
    const second = holdNextLookup()
    const across = checkAgentCliUpdates({}, both)
    await second.asked
    finish()
    expect(await run).toEqual({ ok: true })
    second.answer()
    expect(await across).toEqual({ updates: [offered('goose')], current: ['codebuddy'] })

    const again = runAgentCliUpdate('codebuddy', {})
    await vi.waitFor(() => expect(runProcess).toHaveBeenCalledTimes(2))
    expect(await checkAgentCliUpdates({}, ['codebuddy'])).toEqual({ updates: [], current: [] })
    finish()
    await again
  })

  it('waits for a running update on older phones without blocking desktop or newer phones', async () => {
    const checkMethod = AGENT_CLI_UPDATE_METHODS.find((m) => m.name === 'agentCliUpdate.check')
    if (!checkMethod || checkMethod.name !== 'agentCliUpdate.check') {
      throw new Error('agentCliUpdate.check method missing')
    }
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    onTestFinished(() => finish.resolve())
    runProcess.mockImplementation(async ({ program }) => {
      // Runtime startup can also run a host name lookup.
      if (program === '/compat/claude') {
        started.resolve()
        await finish.promise
        onDisk.set(program, '2.0.0')
      }
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    })

    testState.dir = mkdtempSync(join(tmpdir(), 'cli-update-compat-'))
    const runtime = new OrcaRuntimeService(createStore())
    onTestFinished(async () => {
      announceAgentCliUpdatesFinished(() => {})
      await closeTestStores()
      rmSync(testState.dir, { recursive: true, force: true })
    })
    const callCheck = (ctx: Omit<RpcContext, 'runtime'>, agents: string[]) =>
      checkMethod.handler({ agents }, { runtime, ...ctx })

    findOwnAgentCli.mockImplementation(async (agent) => cliAt(`/compat/${agent}`))
    onDisk = new Map([
      ['/compat/claude', '1.0.0'],
      ['/compat/goose', '1.0.0']
    ])
    const offered = (agent: string) => expect.objectContaining({ agent, installedVersion: '1.0.0' })

    // Seed lastRead before the update begins, just as a paired phone does before tapping Update.
    expect(await checkAgentCliUpdates({}, ['claude'])).toEqual({
      updates: [offered('claude')],
      current: []
    })

    const run = runAgentCliUpdate('claude', {})
    await started.promise

    // An older phone (no finish-event capability) reconnects mid-run and checks.
    let olderPhoneSettled = false
    const olderPhone = callCheck({ clientKind: 'mobile', clientCapabilities: [] }, [
      'claude',
      'goose'
    ]).then((res) => {
      olderPhoneSettled = true
      return res
    })

    // A relayed phone to a paired server never hears that server's client events, so it also waits.
    let relayedPhoneSettled = false
    const relayedPhone = callCheck(
      {
        clientKind: 'mobile',
        pairedDeviceParentId: 'desktop-1',
        clientCapabilities: [AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY]
      },
      ['claude', 'goose']
    ).then((res) => {
      relayedPhoneSettled = true
      return res
    })

    // A direct newer phone racing ahead of runtime.clientCapabilities.update unblocks once advertised.
    const racingCaps = new RuntimeClientCapabilities()
    const racingNewerPhone = callCheck(
      { clientKind: 'mobile', clientCapabilities: [], capabilitySource: racingCaps },
      ['claude', 'goose']
    )

    // Desktop and newer phones must still answer immediately while the older phone waits (#71362).
    expect(
      await callCheck({ clientKind: 'runtime', clientCapabilities: [] }, ['claude', 'goose'])
    ).toEqual({
      updates: [offered('claude'), offered('goose')],
      current: []
    })
    expect(
      await callCheck(
        {
          clientKind: 'mobile',
          clientCapabilities: [AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY]
        },
        ['claude', 'goose']
      )
    ).toEqual({
      updates: [offered('claude'), offered('goose')],
      current: []
    })
    racingCaps.replace([AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY])
    expect(await racingNewerPhone).toEqual({
      updates: [offered('claude'), offered('goose')],
      current: []
    })
    expect(olderPhoneSettled).toBe(false)
    expect(relayedPhoneSettled).toBe(false)

    // Once the update succeeds, older and relayed phones get the post-update state with claude current.
    finish.resolve()
    expect(await run).toEqual({ ok: true })
    expect(await olderPhone).toEqual({
      updates: [offered('goose')],
      current: ['claude']
    })
    expect(await relayedPhone).toEqual({
      updates: [offered('goose')],
      current: ['claude']
    })
  })

  it('bounds legacy mobile update waits by deadline and aborts immediately on disconnect', async () => {
    findOwnAgentCli.mockImplementation(async (agent) => cliAt(`/bounded/${agent}`))
    onDisk = new Map([['/bounded/claude', '1.0.0']])
    const offered = expect.objectContaining({ agent: 'claude', installedVersion: '1.0.0' })
    let finish = () => {}
    onTestFinished(() => finish())
    runProcess.mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      onDisk.set('/bounded/claude', '2.0.0')
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    })

    expect(await checkAgentCliUpdates({}, ['claude'])).toEqual({
      updates: [offered],
      current: []
    })

    const run = runAgentCliUpdate('claude', {})
    await vi.waitFor(() => expect(runProcess).toHaveBeenCalledOnce())
    findOwnAgentCli.mockClear()

    // A slow update past the wait cap still answers with the cached offer and never probes mid-run.
    expect(await checkAgentCliUpdates({}, ['claude'], { waitForRunningUpdatesMs: 25 })).toEqual({
      updates: [offered],
      current: []
    })
    expect(findOwnAgentCli).not.toHaveBeenCalledWith('claude', {})

    // Disconnecting aborts the wait immediately without waiting for the cap or probing.
    const controller = new AbortController()
    const aborted = checkAgentCliUpdates({}, ['claude'], {
      waitForRunningUpdatesMs: 60_000,
      signal: controller.signal
    })
    controller.abort()
    expect(await aborted).toEqual({ updates: [], current: [] })
    expect(findOwnAgentCli).not.toHaveBeenCalledWith('claude', {})

    finish()
    expect(await run).toEqual({ ok: true })
  })

  it('reports success when the update fails but the CLI is already the latest', async () => {
    onDisk = new Map([['/b/bin/opencode', '1.0.0']])
    found = '/b/bin/opencode'
    expect(await checkAgentCliUpdates({}, ['opencode'])).toMatchObject({
      updates: [{ agent: 'opencode' }],
      current: []
    })
    // The desktop app updated the CLI its wrapper runs; `opencode upgrade` can't detect that install.
    onDisk.set('/b/bin/opencode', '2.0.0')
    runProcess.mockResolvedValue({ code: 1, stdout: '', stderr: 'unsupported', timedOut: false })

    expect(await runAgentCliUpdate('opencode', {})).toEqual({ ok: true })
  })

  it('names the CLI Orca reads when the update landed in a copy shadowed by it', async () => {
    onDisk = new Map([
      ['/npm/bin/claude', '1.0.0'],
      ['/home/bin/claude', '1.0.0']
    ])
    found = '/npm/bin/claude'
    update = () => onDisk.set('/home/bin/claude', '2.0.0')

    const failed = await runAgentCliUpdate('claude', {})

    expect(failed).toMatchObject({ ok: false })
    expect(failed.ok ? '' : failed.output).toContain(
      'Orca reads Claude Code 1.0.0 from /npm/bin/claude; the latest release is 2.0.0.'
    )
    // The user drops the shadowing PATH entry; the check now reads the updated copy at its latest release.
    found = '/home/bin/claude'
    expect(await checkAgentCliUpdates({}, ['claude'])).toEqual({
      updates: [],
      current: ['claude']
    })
  })

  it('keeps unified Cursor CLI current and accepts legacy-to-unified migration updates', async () => {
    latestAgentCliRelease.mockImplementation(async (source: AgentCliReleaseSource) =>
      source.kind === 'grok-unified' ? '2.0.15' : '2026.12.04'
    )

    // Unified 2.0.15 must compare against the unified feed (2.0.15), not ACP registry (2026.12.04).
    found = '/Users/a/.grok/downloads/agent-host-2.0.15-macos-aarch64'
    onDisk = new Map([[found, '2.0.15']])
    expect(await checkAgentCliUpdates({}, ['cursor'])).toEqual({
      updates: [],
      current: ['cursor']
    })

    // Legacy dated Cursor CLI migrating to unified 2.0.15 during `cursor-agent update` succeeds.
    found = '/Users/a/.local/share/cursor-agent/versions/2026.10.20/cursor-agent'
    onDisk = new Map([[found, '2026.10.20']])
    update = () => {
      found = '/Users/a/.grok/downloads/agent-host-2.0.15-macos-aarch64'
      onDisk.set(found, '2.0.15')
    }
    expect(await runAgentCliUpdate('cursor', {})).toEqual({ ok: true })
  })

  it('invalidates release cache only when refreshModelList observes a changed manifest', async () => {
    found = '/usr/local/bin/codex'
    onDisk = new Map([[found, '0.172.0']])
    latestAgentCliRelease.mockResolvedValue('0.172.0')
    refreshModelRequirementsOnDemand.mockResolvedValueOnce({ list: { models: [] }, changed: false })
    await checkAgentCliUpdates({}, ['codex'], { refreshModelList: true })
    expect(invalidateAgentCliReleaseCache).not.toHaveBeenCalled()
    const req = { id: 'gpt-next', name: 'GPT-Next', minVersion: '0.173.0' }
    refreshModelRequirementsOnDemand.mockResolvedValueOnce({
      list: { models: [{ agent: 'codex', ...req }] },
      changed: true
    })
    latestAgentCliRelease.mockResolvedValueOnce('0.173.0')
    readSplitModelsNeedingCliUpdate.mockResolvedValueOnce({ reachable: [req], channelLagged: [] })
    expect(await checkAgentCliUpdates({}, ['codex'], { refreshModelList: true })).toMatchObject({
      updates: [
        { agent: 'codex', installedVersion: '0.172.0', latestVersion: '0.173.0', models: [req] }
      ],
      current: []
    })
    expect(invalidateAgentCliReleaseCache).toHaveBeenCalledTimes(1)
  })

  it('emits channelLags on current and behind Homebrew casks and gates switchCommand on stable cask + @latest version', async () => {
    const opus = { id: 'claude-opus-5-5', name: 'Opus 5.5', minVersion: '2.1.280' }
    const switchCmd = 'brew uninstall --cask claude-code && brew install --cask claude-code@latest'
    readSplitModelsNeedingCliUpdate.mockResolvedValue({ reachable: [], channelLagged: [opus] })
    const mockBrew = (latestCask: string) =>
      latestAgentCliRelease.mockImplementation(async (s: AgentCliReleaseSource) =>
        s.kind === 'homebrew-cask' && s.cask === 'claude-code@latest' ? latestCask : '2.1.275'
      )
    found = '/opt/homebrew/Caskroom/claude-code/2.1.275/claude'
    onDisk = new Map([[found, '2.1.275']])
    mockBrew('2.1.280')
    expect(await checkAgentCliUpdates({}, ['claude'])).toEqual({
      updates: [],
      current: ['claude'],
      channelLags: [
        {
          agent: 'claude',
          installedVersion: '2.1.275',
          channelLatestVersion: '2.1.275',
          models: [opus],
          switchCommand: switchCmd
        }
      ]
    })
    // Behind stable cask when @latest < minVersion: updates[] + channelLags without switchCommand.
    found = '/opt/homebrew/Caskroom/claude-code/2.1.270/claude'
    onDisk.set(found, '2.1.270')
    mockBrew('2.1.279')
    const behindLag = await checkAgentCliUpdates({}, ['claude'])
    expect(behindLag.updates).toHaveLength(1)
    expect(behindLag.channelLags).toEqual([
      {
        agent: 'claude',
        installedVersion: '2.1.270',
        channelLatestVersion: '2.1.275',
        models: [opus]
      }
    ])
    // Already on claude-code@latest: never emits switchCommand.
    found = '/opt/homebrew/Caskroom/claude-code@latest/2.1.275/claude'
    onDisk.set(found, '2.1.275')
    latestAgentCliRelease.mockResolvedValue('2.1.275')
    expect(
      (await checkAgentCliUpdates({}, ['claude'])).channelLags?.[0].switchCommand
    ).toBeUndefined()
  })

  it('runs resolved npm for global dsh updates and returns manual fallback on failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-cli-update-dsh-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const npmName = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    const touch = async (file: string, body = '') => {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, body, { mode: 0o755 })
    }
    const binDir = join(root, 'bin')
    const npmBinary = join(binDir, npmName)
    const dshProgram = join(binDir, 'dsh')
    await touch(npmBinary)
    await touch(dshProgram)
    const dshRel = join('node_modules', '@deepseek-ai', 'dsh', 'bin', 'dsh')
    const dshRealPath = join(root, 'lib', dshRel)
    const makeDsh = (
      program: string,
      realPath: string,
      folder: string,
      packageRoot?: string,
      link = program
    ) => ({
      program,
      realPath,
      env: { PATH: folder },
      command: 'dsh',
      version: { prefixArgs: [], env: {} },
      packageManager: {
        kind: 'npm',
        link,
        folder,
        ...(packageRoot ? { packageRoot } : {}),
        commandOnPath: true,
        managerOnPath: true
      }
    })
    const dshCli = makeDsh(dshProgram, dshRealPath, binDir)
    findOwnAgentCli.mockResolvedValue(dshCli)
    onDisk = new Map([[dshProgram, '0.2.2']])
    update = () => onDisk.set(dshProgram, '2.0.0')

    expect(await runAgentCliUpdate('dsh', {})).toEqual({ ok: true })
    expect(runProcess).toHaveBeenCalledWith(
      expect.objectContaining({
        program: npmBinary,
        args: ['install', '-g', '--prefix', root, '@deepseek-ai/dsh@latest']
      }),
      expect.anything()
    )

    const quotePrefix = (value: string) =>
      process.platform === 'win32'
        ? /^[a-zA-Z0-9_./@:\\-]+$/.test(value)
          ? value
          : quoteCmdDoubleQuoted(value)
        : quotePosixShellUnlessPlain(value)
    const failNpm = { code: 1, stdout: '', stderr: 'npm error E404 Not Found', timedOut: false }
    onDisk.set(dshProgram, '0.2.2')
    runProcess.mockResolvedValueOnce(failNpm)
    const failed = await runAgentCliUpdate('dsh', {})
    expect(failed).toMatchObject({
      ok: false,
      command: `npm install -g --prefix ${quotePrefix(root)} @deepseek-ai/dsh@latest`
    })
    expect(failed.ok ? '' : failed.output).toContain('npm error E404 Not Found')

    // Quotes fallback command when the detected prefix contains spaces.
    const spacedRoot = join(root, 'my tools')
    const spacedBin = join(spacedRoot, 'bin')
    await touch(join(spacedBin, npmName))
    const spacedProgram = join(spacedBin, 'dsh')
    const spacedCli = makeDsh(spacedProgram, join(spacedRoot, 'lib', dshRel), spacedBin)
    findOwnAgentCli.mockResolvedValueOnce(spacedCli).mockResolvedValueOnce(spacedCli)
    onDisk = new Map([[spacedProgram, '0.2.2']])
    runProcess.mockResolvedValueOnce(failNpm)
    expect(await runAgentCliUpdate('dsh', {})).toMatchObject({
      ok: false,
      command: `npm install -g --prefix ${quotePrefix(spacedRoot)} @deepseek-ai/dsh@latest`
    })

    // Fails when exit 0 cannot verify the intended install's version.
    onDisk = new Map([[dshProgram, '0.2.2']])
    update = () => onDisk.delete(dshProgram)
    const unverifiable = await runAgentCliUpdate('dsh', {})
    expect(unverifiable).toMatchObject({ ok: false })
    expect(unverifiable.ok ? '' : unverifiable.output).toContain(dshProgram)

    // Fails when a different already-current copy appears on PATH while the intended install stayed behind.
    const otherProgram = join(root, 'other', 'bin', 'dsh')
    const otherRealPath = join(root, 'other', 'lib', dshRel)
    onDisk = new Map([
      [dshProgram, '0.2.2'],
      [otherProgram, '2.0.0']
    ])
    findOwnAgentCli
      .mockResolvedValueOnce(dshCli)
      .mockResolvedValueOnce({ ...dshCli, program: otherProgram, realPath: otherRealPath })
    update = () => {}
    const shadowed = await runAgentCliUpdate('dsh', {})
    expect(shadowed).toMatchObject({ ok: false })
    expect(shadowed.ok ? '' : shadowed.output).toContain(dshProgram)

    const runDsh = (
      before: ReturnType<typeof makeDsh>,
      after: ReturnType<typeof makeDsh> | null
    ) => {
      onDisk = new Map([
        [before.program, '0.2.2'],
        [otherProgram, '2.0.0']
      ])
      findOwnAgentCli.mockResolvedValueOnce(before).mockResolvedValueOnce(after)
      update = () => onDisk.set(before.program, '2.0.0')
      return runAgentCliUpdate('dsh', {})
    }

    // Fails when the launcher at cli.program is retargeted to a binary outside plan.prefix.
    const outsideRealPath = join(dirname(root), 'outside-dsh', 'bin', 'dsh')
    expect(await runDsh(dshCli, { ...dshCli, realPath: outsideRealPath })).toMatchObject({
      ok: false
    })

    // Allows symlinked global node_modules under packageRoot and rejects targets outside both.
    const realRoot = await realpath(root)
    const storeModules = join(realRoot, 'external-store', 'node_modules')
    const storeDsh = join(storeModules, '@deepseek-ai', 'dsh', 'bin', 'dsh')
    const symBin = join(realRoot, 'sym', 'bin')
    await touch(join(symBin, npmName))
    await touch(storeDsh)
    await mkdir(join(realRoot, 'sym', 'lib'), { recursive: true })
    await symlink(
      storeModules,
      join(realRoot, 'sym', 'lib', 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    const symCli = makeDsh(join(symBin, 'dsh'), storeDsh, symBin, storeModules)
    expect(await runDsh(symCli, symCli)).toEqual({ ok: true })
    expect(await runDsh(symCli, { ...symCli, realPath: outsideRealPath })).toMatchObject({
      ok: false
    })

    // Re-resolves cli.program live when post-update discovery returns null instead of trusting stale realPath.
    if (process.platform !== 'win32') {
      const liveBin = join(realRoot, 'null-disc', 'bin')
      const insideFile = join(realRoot, 'null-disc', 'lib', dshRel)
      const runtimeFile = join(realRoot, 'agent-runtimes', 'dsh', 'bin', 'dsh')
      await touch(join(liveBin, 'npm'))
      await touch(insideFile)
      await touch(runtimeFile)
      const liveProgram = join(liveBin, 'dsh')
      const liveCli = makeDsh(liveProgram, insideFile, liveBin)
      await symlink(runtimeFile, liveProgram)
      expect(await runDsh(liveCli, null)).toMatchObject({ ok: false })
      await rm(liveProgram)
      await symlink(insideFile, liveProgram)
      expect(await runDsh(liveCli, null)).toEqual({ ok: true })
    }

    // Parses Windows .cmd shim script targets when another PATH entry shadows the updated prefix.
    const cmdPrefix = join(realRoot, 'win-prefix')
    const cmdBin = join(cmdPrefix, 'bin')
    const cmdInside = join(cmdPrefix, `${dshRel}.js`)
    await touch(join(cmdBin, npmName))
    await touch(cmdInside)
    const cmdProgram = join(cmdPrefix, 'dsh.cmd')
    const cmdCli = makeDsh(cmdProgram, cmdInside, cmdBin, undefined, join(cmdBin, 'dsh'))
    const cmdShadowed = { ...cmdCli, program: otherProgram, realPath: otherRealPath }
    await writeFile(cmdProgram, npmProgNodeShim('..\\elsewhere\\dsh.js'))
    expect(await runDsh(cmdCli, cmdShadowed)).toMatchObject({ ok: false })
    await writeFile(cmdProgram, npmProgNodeShim('.\\node_modules\\@deepseek-ai\\dsh\\bin\\dsh.js'))
    expect(await runDsh(cmdCli, cmdShadowed)).toEqual({ ok: true })
  })
})

function unattended() {
  return {
    cli: cliAt(found),
    targetVersion: '2.0.0',
    signal: new AbortController().signal,
    valid: () => true,
    onStart: vi.fn(),
    admit: async () => true
  }
}

it.each([null, '1.9.0', '2.0.0', '2.0.1'])(
  'verifies an automatic update against its admitted target with %s',
  async (after) => {
    found = '/native/verify'
    onDisk = new Map([[found, '1.0.0']])
    update = () => {
      if (after) {
        onDisk.set(found, after)
      } else {
        onDisk.delete(found)
      }
    }
    const finished = vi.fn()
    const stop = onAgentCliUpdateFinished(finished)
    const result = await runAgentCliUpdate('claude', {}, unattended())
    stop()
    expect(finished).not.toHaveBeenCalled()
    expect(expire).toHaveBeenCalledOnce()
    expect(result.ok).toBe(after === '2.0.0' || after === '2.0.1')
    if (!after) {
      expect(result).toMatchObject({ output: "Couldn't verify update" })
    }
    expect(latestAgentCliRelease).not.toHaveBeenCalled()
  }
)

it('requires a readable version before unattended mutation', async () => {
  found = '/native/unread'
  onDisk.clear()
  expect(await runAgentCliUpdate('claude', {}, unattended())).toMatchObject({ ok: false })
  expect(runProcess).not.toHaveBeenCalled()
})

it.each([false, true])(
  'gives manual installs precedence and promotes a joined run (%s)',
  async (promote) => {
    const slots = Promise.withResolvers<void>()
    const first = Promise.withResolvers<void>()
    const order: string[] = []
    findOwnAgentCli.mockImplementation(async (agent) => cliAt(`/bin/${agent}`))
    readAgentCliVersion.mockResolvedValue({ version: '1.0.0' })
    runProcess.mockImplementation(async ({ program }) => {
      order.push(program)
      if (order.length === 1) {
        await slots.promise
      } else if (order.length <= 3) {
        await first.promise
      } else if (order.length === 4) {
        first.resolve()
      }
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    })
    const active = (['opencode', 'omp', 'kilo'] as const).map((agent) =>
      runAgentCliUpdate(agent, {})
    )
    await vi.waitFor(() => expect(order).toHaveLength(3))
    const auto = runAgentCliUpdate('claude', {}, { ...unattended(), cli: cliAt('/bin/claude') })
    await vi.waitFor(() =>
      expect(readAgentCliVersion).toHaveBeenCalledWith(
        expect.objectContaining({ program: '/bin/claude' })
      )
    )
    const manual = runAgentCliUpdate('antigravity', {})
    await vi.waitFor(() => expect(findOwnAgentCli).toHaveBeenCalledWith('antigravity', {}))
    if (promote) {
      expect(runAgentCliUpdate('claude', {})).toBe(auto)
    }
    slots.resolve()
    await Promise.all([...active, auto, manual, first.promise])
    expect(order[3]).toBe(promote ? '/bin/claude' : '/bin/antigravity')
  }
)

it.each(['busy', 'opt-out', 'admitted'])(
  'preserves a manual request joining during automatic admission (%s)',
  async (reason) => {
    found = `/native/promote-${reason}`
    onDisk = new Map([[found, '1.0.0']])
    update = () => {
      onDisk.set(found, '2.0.0')
    }
    const queued = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const controller = new AbortController()
    const onStart = vi.fn()
    const auto = runAgentCliUpdate(
      'claude',
      {},
      {
        ...unattended(),
        onStart,
        signal: controller.signal,
        admit: async () => {
          queued.resolve()
          await resume.promise
          return reason !== 'busy'
        }
      }
    )
    await queued.promise
    const finished = vi.fn()
    const stop = onAgentCliUpdateFinished(finished)
    const manual = runAgentCliUpdate('claude', {})
    if (reason === 'opt-out') {
      controller.abort()
    }
    resume.resolve()
    expect(await manual).toEqual({ ok: true })
    await auto
    stop()
    expect(finished).toHaveBeenCalledExactlyOnceWith('claude')
    expect(onStart).not.toHaveBeenCalled()
    expect(runProcess).toHaveBeenCalledOnce()
  }
)

it('checks authority inside launch before starting or expiring launch scopes', async () => {
  found = '/native/revoked'
  onDisk = new Map([[found, '1.0.0']])
  let valid = true
  const auto = { ...unattended(), valid: () => valid }
  runProcess.mockImplementationOnce(async (spec) => {
    valid = false
    spec.launch(spec)
  })
  expect(await runAgentCliUpdate('claude', {}, auto)).toMatchObject({
    ok: false,
    output: 'Update deferred'
  })
  expect(auto.onStart).not.toHaveBeenCalled()
  expect(expire).not.toHaveBeenCalled()
})

it('removes temporary npm update logs after a manual update succeeds, fails, or throws', async () => {
  const userData = await mkdtemp(join(tmpdir(), 'agent-cli-update-run-'))
  onTestFinished(async () => {
    await rm(userData, { recursive: true, force: true })
  })
  getProfileUserDataPath.mockReturnValue(userData)
  const emptyNpmrc = join(userData, 'empty.npmrc')
  found = '/npm/bin/opencode'
  findOwnAgentCli.mockImplementation(async () => ({
    ...cliAt(found),
    env: { npm_config_userconfig: emptyNpmrc, npm_config_globalconfig: emptyNpmrc }
  }))

  let observedDir: string | undefined
  onDisk = new Map([[found, '1.0.0']])
  runProcess.mockImplementation(
    async (spec: { env: Record<string, string>; launch: (s: unknown) => void }) => {
      spec.launch(spec)
      observedDir = spec.env.npm_config_logs_dir
      if (observedDir) {
        await writeFile(
          join(observedDir, '2026-12-16T14_10_18_000Z-debug-0.log'),
          '17 verbose exit 0\n'
        )
      }
      onDisk.set(found, '2.0.0')
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    }
  )

  expect(await runAgentCliUpdate('opencode', {})).toEqual({ ok: true })
  expect(observedDir).toBe(join(userData, 'agent-cli-update-npm-logs', 'opencode'))
  await expect(access(observedDir!)).rejects.toThrow()

  // Cleaned up after a failed manual update, and dangling pointers to the temp log are stripped from updater stderr too.
  onDisk.set(found, '1.0.0')
  runProcess.mockImplementation(
    async (spec: { env: Record<string, string>; launch: (s: unknown) => void }) => {
      spec.launch(spec)
      observedDir = spec.env.npm_config_logs_dir
      const logFile = join(observedDir!, '2026-12-16T14_10_19_000Z-debug-0.log')
      await writeFile(
        logFile,
        `8 verbose argv "install" "--global" "opencode-ai@2.0.0"\n19 error code ECONNREFUSED\n29 verbose exit 1\n32 error A complete log of this run can be found in: ${logFile}\n`
      )
      return {
        code: 1,
        stdout: '',
        stderr: `Upgrade failed\nnpm error A complete log of this run can be found in: ${logFile}\n`,
        timedOut: false
      }
    }
  )

  const failed = await runAgentCliUpdate('opencode', {})
  expect(failed).toMatchObject({ ok: false })
  expect(failed.ok ? '' : failed.output).toContain('npm error code ECONNREFUSED')
  expect(failed.ok ? '' : failed.output).not.toContain(
    'A complete log of this run can be found in:'
  )
  await expect(access(observedDir!)).rejects.toThrow()

  // Also cleaned up if the updater throws before returning a result.
  runProcess.mockImplementationOnce(async (spec: { env: Record<string, string> }) => {
    observedDir = spec.env.npm_config_logs_dir
    throw new Error('spawn ENOENT')
  })
  expect(await runAgentCliUpdate('opencode', {})).toMatchObject({
    ok: false,
    output: 'spawn ENOENT'
  })
  await expect(access(observedDir!)).rejects.toThrow()
})
