import { beforeEach, describe, expect, it, vi } from 'vitest'

const { findOwnAgentCli, latestAgentCliRelease, readAgentCliVersion, runProcess } = vi.hoisted(
  () => ({
    findOwnAgentCli: vi.fn(),
    latestAgentCliRelease: vi.fn(),
    readAgentCliVersion: vi.fn(),
    runProcess: vi.fn()
  })
)

vi.mock('@orca/process-host', () => ({ runProcess }))
vi.mock('./agent-cli-own-install', () => ({ findOwnAgentCli }))
vi.mock('../agent-launch/preflight/agent-cli-version-probe', () => ({ readAgentCliVersion }))
// The launcher file stays put while the version behind it changes.
vi.mock('../native-chat/agent-model-catalog/agent-model-catalog-input-stamp', () => ({
  agentModelCatalogInputStamp: async () => 'launcher'
}))
vi.mock('../native-chat/agent-model-catalog/agent-model-catalog-store', () => ({
  agentModelCatalogStore: { expireLaunchScopes: () => {} }
}))
vi.mock('./agent-cli-latest-release', () => ({ latestAgentCliRelease }))
vi.mock('./agent-cli-model-requirements', () => ({ readModelsNeedingCliUpdate: async () => [] }))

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
  findOwnAgentCli.mockImplementation(async () => cliAt(found))
  readAgentCliVersion.mockImplementation(async ({ program }: { program: string }) => ({
    version: onDisk.get(program) ?? null
  }))
  runProcess.mockImplementation(async () => {
    update()
    return { code: 0, stdout: '', stderr: '', timedOut: false }
  })
  latestAgentCliRelease.mockResolvedValue('2.0.0')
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

  it('answers checks asked before and during an update with the updated version', async () => {
    onDisk = new Map([['/slow/bin/claude', '1.0.0']])
    found = '/slow/bin/claude'
    update = () => onDisk.set('/slow/bin/claude', '2.0.0')
    let lookupStarted = () => {}
    const started = new Promise<void>((resolve) => {
      lookupStarted = resolve
    })
    let answerLookup = () => {}
    latestAgentCliRelease.mockImplementationOnce(() => {
      lookupStarted()
      return new Promise((resolve) => {
        answerLookup = () => resolve('2.0.0')
      })
    })

    const before = checkAgentCliUpdates({}, ['claude'])
    await started
    const run = runAgentCliUpdate('claude', {})
    const during = checkAgentCliUpdates({}, ['claude'])
    answerLookup()

    expect(await run).toEqual({ ok: true })
    expect(await before).toEqual({ updates: [], current: ['claude'] })
    expect(await during).toEqual({ updates: [], current: ['claude'] })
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
})
