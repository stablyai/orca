import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onAgentCliUpdateFinished } from './agent-cli-update-events'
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
vi.mock('./agent-cli-own-install', () => ({ findOwnAgentCli }))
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

import { checkAgentCliUpdates, runAgentCliUpdate } from './agent-cli-update-service'
import type { AgentCliReleaseSource } from './agent-cli-latest-release'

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
