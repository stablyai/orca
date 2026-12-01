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
import { blockedInstalls } from './agent-cli-install-lock'
import { installKey } from './agent-cli-install-version'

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
  runProcess.mockImplementation(
    async ({ onChildTerminated }: { onChildTerminated: () => void }) => {
      update()
      onChildTerminated()
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    }
  )
  latestAgentCliRelease.mockResolvedValue('2.0.0')
})

describe('runAgentCliUpdate', () => {
  it('reads the replacement in the same Homebrew installation', async () => {
    found = '/homebrew/Cellar/opencode/1.0.0/bin/opencode'
    onDisk = new Map([[found, '1.0.0']])
    update = () => {
      found = '/homebrew/Cellar/opencode/2.0.0/bin/opencode'
      onDisk.set(found, '2.0.0')
    }

    expect(await runAgentCliUpdate('opencode', {})).toEqual({ ok: true, verifiedVersion: '2.0.0' })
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

    expect(await run).toEqual({ ok: true, verifiedVersion: '2.0.0' })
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
    runProcess.mockImplementationOnce(
      async ({ onChildTerminated }: { onChildTerminated: () => void }) => {
        onDisk.set('/b/bin/opencode', '2.0.0')
        onChildTerminated()
        return { code: 1, stdout: '', stderr: 'unsupported', timedOut: false }
      }
    )
    expect(await runAgentCliUpdate('opencode', {})).toEqual({ ok: true, verifiedVersion: '2.0.0' })
  })

  it('does not accept an updater that exits cleanly but leaves its replacement unreadable', async () => {
    found = '/unreadable/bin/claude'
    onDisk = new Map([[found, '1.0.0']])
    update = () => onDisk.delete(found)

    expect(await runAgentCliUpdate('claude', {})).toMatchObject({
      ok: false,
      output: 'Orca could not read the version of /unreadable/bin/claude after the update.'
    })
  })

  it('serializes alias updates and verifies the second request without another install', async () => {
    found = '/alias/bin/opencode'
    onDisk = new Map([[found, '1.0.0']])
    let mutations = 0
    update = () => {
      mutations++
      onDisk.set(found, '2.0.0')
    }

    expect(
      await Promise.all([runAgentCliUpdate('opencode', {}), runAgentCliUpdate('opencode2', {})])
    ).toEqual([
      { ok: true, verifiedVersion: '2.0.0' },
      { ok: true, verifiedVersion: '2.0.0' }
    ])
    expect(mutations).toBe(1)
  })
  it('rejects a launcher retargeted to an unrelated already-current install', async () => {
    let actual = '/install-a/bin/claude'
    const launcher = '/path/bin/claude'
    onDisk = new Map([[launcher, '1.0.0']])
    findOwnAgentCli.mockImplementation(async () => ({ ...cliAt(launcher), realPath: actual }))
    update = () => {
      actual = '/install-b/bin/claude'
      onDisk.set(launcher, '2.0.0')
    }
    expect(await runAgentCliUpdate('claude', {})).toMatchObject({
      ok: false,
      // The launcher now leads to another installation, so Orca does not read it as this one's result.
      output:
        'Orca could not read the version of /path/bin/claude (/install-a/bin/claude) after the update.'
    })
  })

  it('verifies a sibling Claude native version in the same installation', async () => {
    let actual = '/home/fixture/.local/share/claude/versions/1.0.0'
    const launcher = '/path/bin/claude'
    onDisk = new Map([[launcher, '1.0.0']])
    findOwnAgentCli.mockImplementation(async () => ({ ...cliAt(launcher), realPath: actual }))
    update = () => {
      actual = '/home/fixture/.local/share/claude/versions/2.0.0'
      onDisk.set(launcher, '2.0.0')
    }
    expect(await runAgentCliUpdate('claude', {})).toEqual({ ok: true, verifiedVersion: '2.0.0' })
  })

  it('replies to a held alias probe with the post-update version', async () => {
    found = '/alias-check/bin/opencode'
    onDisk = new Map([[found, '1.0.0']])
    update = () => onDisk.set(found, '2.0.0')
    const reading = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<{ version: string }>()
    readAgentCliVersion.mockImplementationOnce(() => {
      reading.resolve()
      return finish.promise
    })
    const check = checkAgentCliUpdates({}, ['opencode2'])
    await reading.promise
    const mutation = runAgentCliUpdate('opencode', {})
    await vi.waitFor(() => expect(findOwnAgentCli).toHaveBeenCalledWith('opencode', {}))
    expect(runProcess).not.toHaveBeenCalled()
    finish.resolve({ version: '1.0.0' })
    expect(await mutation).toEqual({ ok: true, verifiedVersion: '2.0.0' })
    expect(await check).toEqual({ updates: [], current: ['opencode2'] })
    expect(await checkAgentCliUpdates({}, ['opencode2'])).toEqual({
      updates: [],
      current: ['opencode2']
    })
  })

  it('does not let an alias check arriving after the write scan join the older read', async () => {
    found = '/alias-late/bin/opencode'
    onDisk = new Map([[found, '1.0.0']])
    update = () => onDisk.set(found, '2.0.0')
    const reading = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<{ version: string }>()
    readAgentCliVersion.mockImplementationOnce(() => {
      reading.resolve()
      return finish.promise
    })
    const first = checkAgentCliUpdates({}, ['opencode2'])
    await reading.promise
    const mutation = runAgentCliUpdate('opencode', {})
    await vi.waitFor(() => expect(findOwnAgentCli).toHaveBeenCalledWith('opencode', {}))
    // Let the writer finish its scan and queue behind the held read.
    await new Promise((resolve) => setTimeout(resolve, 0))
    const second = checkAgentCliUpdates({}, ['opencode2'])
    finish.resolve({ version: '1.0.0' })

    expect(await mutation).toEqual({ ok: true, verifiedVersion: '2.0.0' })
    expect(await first).toEqual({ updates: [], current: ['opencode2'] })
    expect(await second).toEqual({ updates: [], current: ['opencode2'] })
    expect(runProcess).toHaveBeenCalledTimes(1)
  })

  it('keeps other agents when one verify probe rejects', async () => {
    onDisk = new Map([
      ['/verify/bin/claude', '1.0.0'],
      ['/verify/bin/opencode', '1.0.0']
    ])
    findOwnAgentCli.mockImplementation(async (agent: string) =>
      cliAt(`/verify/bin/${agent === 'claude' ? 'claude' : 'opencode'}`)
    )
    let claudeReads = 0
    readAgentCliVersion.mockImplementation(async ({ program }: { program: string }) => {
      // The offer read succeeds; the verify probe of the same CLI fails.
      if (program === '/verify/bin/claude' && ++claudeReads > 1) {
        throw new Error('probe crashed')
      }
      return { version: onDisk.get(program) ?? null }
    })
    const verify = { agents: new Set(['claude'] as const), versions: { claude: 'stale' } }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { updates } = await checkAgentCliUpdates({}, ['claude', 'opencode'], verify)

    expect(updates.map((update) => update.agent).sort()).toEqual(['claude', 'opencode'])
    expect(verify.versions).toEqual({})
    warn.mockRestore()
  })

  it('withholds current from an install whose updater may still be running', async () => {
    found = '/blocked-current/bin/claude'
    onDisk = new Map([[found, '2.0.0']])
    const verify = { agents: new Set(['claude'] as const), versions: {} }
    blockedInstalls.add(installKey(cliAt(found)))
    try {
      // The version already reached the target, but the earlier updater was not seen to stop.
      expect(await checkAgentCliUpdates({}, ['claude'], verify)).toEqual({
        updates: [],
        current: []
      })
      expect(verify.versions).toEqual({})
    } finally {
      blockedInstalls.delete(installKey(cliAt(found)))
    }

    // Once the host confirms cleanup (here, a fresh host process), the same read is current.
    expect(await checkAgentCliUpdates({}, ['claude'], verify)).toEqual({
      updates: [],
      current: ['claude']
    })
    expect(verify.versions).toEqual({ claude: '2.0.0' })
  })

  it("keeps the host's opt-out even for a verification a client asks for", async () => {
    found = '/opted-out/bin/claude'
    onDisk = new Map([[found, '2.0.0']])
    const verify = { agents: new Set(['claude'] as const), versions: {} }

    expect(await checkAgentCliUpdates({ checkAgentCliUpdates: false }, ['claude'], verify)).toEqual(
      { updates: [], current: [], disabled: true }
    )
    expect(verify.versions).toEqual({})
    expect(readAgentCliVersion).not.toHaveBeenCalled()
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
})
