import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as HookTrustPromotion from './hook-trust-promotion'
import type * as UserHookMirroring from './codex-hook-user-mirroring'
import type * as NodeOs from 'node:os'
import type * as NodeFs from 'node:fs'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { homedirMock, interruption, race, unreadable } = vi.hoisted(() => {
  const race: { afterPromotion: (() => void) | null } = { afterPromotion: null }
  const unreadable: { path: string | null } = { path: null }
  return {
    homedirMock: vi.fn<() => string>(),
    interruption: { beforeSnapshot: false },
    race,
    unreadable
  }
})

// Models an EACCES file: its reads fail until it is removed.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const patched = {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      if (args[0] === unreadable.path) {
        throw Object.assign(new Error(`EACCES: permission denied, open '${args[0]}'`), {
          code: 'EACCES'
        })
      }
      return actual.readFileSync(...args)
    },
    rmSync: (...args: Parameters<typeof actual.rmSync>) => {
      if (args[0] === unreadable.path) {
        unreadable.path = null
      }
      actual.rmSync(...args)
    }
  }
  return { ...patched, default: patched }
})

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

// Models a pass that dies after its runtime trust writes and before its provenance snapshot.
vi.mock('./hook-trust-promotion', async (importOriginal) => {
  const actual = await importOriginal<typeof HookTrustPromotion>()
  return {
    ...actual,
    snapshotCodexRuntimeHookTrustProvenance: (runtimeHomePath: string) =>
      !interruption.beforeSnapshot &&
      actual.snapshotCodexRuntimeHookTrustProvenance(runtimeHomePath)
  }
})

// Both passes plan their hooks between promotion and the provenance invalidation.
vi.mock('./codex-hook-user-mirroring', async (importOriginal) => {
  const actual = await importOriginal<typeof UserHookMirroring>()
  return {
    ...actual,
    getRuntimeHooksWithSystemUserHooks: (
      ...args: Parameters<typeof actual.getRuntimeHooksWithSystemUserHooks>
    ) => {
      const write = race.afterPromotion
      race.afterPromotion = null
      write?.()
      return actual.getRuntimeHooksWithSystemUserHooks(...args)
    }
  }
})

const { runCodexHookPassRequest } = await import('../../hooks/installation/codex-hook-pass-worker')
const { writeCodexRuntimeUserHookRefreshEffects } =
  await import('../../hooks/installation/codex-hook-refresh-effects')
const { writeCodexHookInstallEffects } =
  await import('../../hooks/installation/codex-hook-install-effects')
const { getProvenancePath } = await import('./hook-trust-promotion')
const { readHookTrustEntries, upsertHookTrustEntries } = await import('../toml/config-toml-trust')
const { computeCodexTrustedHash } = await import('../identity/codex-trust-identity')

let rootDir: string
const systemHome = (): string => join(rootDir, 'home', '.codex')
const runtimeHome = (): string => join(rootDir, 'runtime')
const hook = { type: 'command', command: 'echo audit' }
const systemHookEntry = () => ({
  sourcePath: join(systemHome(), 'hooks.json'),
  eventLabel: 'pre_tool_use' as const,
  groupIndex: 0,
  handlerIndex: 0,
  command: hook.command
})

function setSystemHookEnabled(enabled: boolean): void {
  const entry = systemHookEntry()
  upsertHookTrustEntries(join(systemHome(), 'config.toml'), [
    { ...entry, trustedHash: computeCodexTrustedHash(entry), enabled }
  ])
}

function runtimeConfigWithInOrcaApproval(): string {
  const scratchPath = join(rootDir, 'approved-config.toml')
  copyFileSync(join(runtimeHome(), 'config.toml'), scratchPath)
  const runtimeEntry = { ...systemHookEntry(), sourcePath: join(runtimeHome(), 'hooks.json') }
  upsertHookTrustEntries(scratchPath, [
    { ...runtimeEntry, trustedHash: computeCodexTrustedHash(runtimeEntry), enabled: true }
  ])
  return readFileSync(scratchPath, 'utf-8')
}

function systemHookEnabled(): boolean | undefined {
  const states = [...readHookTrustEntries(join(systemHome(), 'config.toml')).values()]
  expect(states).toHaveLength(1)
  return states[0].enabled
}

const commandGroup = (command: string) => ({ hooks: [{ type: 'command', command }] })

function writeSystemSessionStart(groups: readonly unknown[]): void {
  writeFileSync(
    join(systemHome(), 'hooks.json'),
    JSON.stringify({ hooks: { SessionStart: groups } })
  )
}

function sessionStartApproval(home: string, groupIndex: number, command: string, enabled: boolean) {
  const entry = {
    sourcePath: join(home, 'hooks.json'),
    eventLabel: 'session_start' as const,
    groupIndex,
    handlerIndex: 0,
    command
  }
  return { ...entry, trustedHash: computeCodexTrustedHash(entry), enabled }
}

const sessionStartHash = (command: string): string =>
  sessionStartApproval(systemHome(), 0, command, true).trustedHash

function approveSessionStartInRuntime(groupIndex: number, command: string): void {
  upsertHookTrustEntries(join(runtimeHome(), 'config.toml'), [
    sessionStartApproval(runtimeHome(), groupIndex, command, true)
  ])
}

beforeEach(() => {
  // Codex keys trust by the resolved home, so fixtures must too (macOS tmpdir is a symlink).
  rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-hook-provenance-')))
  homedirMock.mockReturnValue(join(rootDir, 'home'))
  mkdirSync(systemHome(), { recursive: true })
  mkdirSync(runtimeHome(), { recursive: true })
  writeFileSync(
    join(systemHome(), 'hooks.json'),
    JSON.stringify({ hooks: { PreToolUse: [{ hooks: [hook] }] } })
  )
  writeFileSync(join(systemHome(), 'config.toml'), 'model = "m"\n')
  interruption.beforeSnapshot = false
  race.afterPromotion = null
  unreadable.path = null
})

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
})

it('keeps a prior status approval separate from a user hook during non-terminal launches', async () => {
  setSystemHookEnabled(false)
  const statusHash = `sha256:${'a'.repeat(64)}`
  writeCodexHookInstallEffects(runtimeHome(), { pre_tool_use: statusHash })
  const configPath = join(runtimeHome(), 'config.toml')
  const userHook = {
    ...systemHookEntry(),
    sourcePath: join(runtimeHome(), 'hooks.json'),
    groupIndex: 1
  }
  const userHash = computeCodexTrustedHash(userHook)
  upsertHookTrustEntries(configPath, [{ ...userHook, trustedHash: userHash, enabled: true }])
  const refresh = () =>
    runCodexHookPassRequest({
      mode: 'refresh',
      launch: true,
      preserveStatus: true,
      runtimeHomePath: runtimeHome(),
      configMirror: { runtimeHomePath: runtimeHome(), systemHomePath: systemHome() },
      observation: null
    })

  await refresh()
  expect(systemHookEnabled()).toBe(true)
  setSystemHookEnabled(false)
  await refresh()
  const status = { trustedHash: statusHash, enabled: true }
  expect([...readHookTrustEntries(configPath).values()]).toEqual(
    expect.arrayContaining([status, { trustedHash: userHash, enabled: false }])
  )

  writeFileSync(join(systemHome(), 'hooks.json'), '{"hooks":{}}')
  await refresh()
  expect([...readHookTrustEntries(configPath).values()]).toEqual([status])
})

describe.each([
  { pass: 'refresh', runPass: writeCodexRuntimeUserHookRefreshEffects },
  { pass: 'install', runPass: (home: string) => writeCodexHookInstallEffects(home, {}) }
])('$pass pass', ({ runPass }) => {
  it('does not re-enable a hook disabled in ~/.codex after a pass stopped before its snapshot', () => {
    setSystemHookEnabled(false)
    expect(runPass(runtimeHome())).toEqual({
      kind: 'written',
      complete: true
    })

    setSystemHookEnabled(true)
    interruption.beforeSnapshot = true
    runPass(runtimeHome())
    interruption.beforeSnapshot = false

    setSystemHookEnabled(false)
    runPass(runtimeHome())

    expect(systemHookEnabled()).toBe(false)
  })

  it('promotes an in-Orca approval again once a later pass completes its snapshot', () => {
    setSystemHookEnabled(false)
    interruption.beforeSnapshot = true
    runPass(runtimeHome())
    interruption.beforeSnapshot = false
    runPass(runtimeHome())

    writeFileSync(join(runtimeHome(), 'config.toml'), runtimeConfigWithInOrcaApproval())
    runPass(runtimeHome())

    expect(systemHookEnabled()).toBe(true)
  })

  it('keeps moved approvals when a new approval overwrites their old position', () => {
    const recordedMcpHash = 'sha256:recorded-mcp-approval'
    const mcpGroup = { hooks: [{ type: 'mcp_tool', server: 'demo', tool: 'audit' }] }
    writeSystemSessionStart([...['x', 'r', 's', 't', 'u'].map(commandGroup), mcpGroup])
    const approvals = ['x', 'r', 's', 't', 'u'].map((command, groupIndex) =>
      sessionStartApproval(systemHome(), groupIndex, command, command !== 'r')
    )
    const systemToml = join(systemHome(), 'config.toml')
    upsertHookTrustEntries(systemToml, [
      ...approvals,
      {
        sourcePath: join(systemHome(), 'hooks.json'),
        eventLabel: 'session_start',
        groupIndex: 5,
        handlerIndex: 0,
        trustedHash: recordedMcpHash
      }
    ])
    runPass(runtimeHome())

    // Revoke the mcp_tool approval, remove x, and edit s and u.
    writeFileSync(systemToml, 'model = "m"\n')
    upsertHookTrustEntries(systemToml, approvals)
    writeSystemSessionStart([...['r', 's2', 't', 'u2'].map(commandGroup), mcpGroup])
    runPass(runtimeHome())
    approveSessionStartInRuntime(1, 's2')
    runPass(runtimeHome())

    for (const home of [systemHome(), runtimeHome()]) {
      const trust = readHookTrustEntries(join(home, 'config.toml'))
      const stateAt = (groupIndex: number) =>
        trust.get(`${join(home, 'hooks.json')}:session_start:${groupIndex}:0`)
      expect(stateAt(0)).toEqual({ trustedHash: sessionStartHash('r'), enabled: false })
      expect(stateAt(1)).toEqual({ trustedHash: sessionStartHash('s2'), enabled: true })
      const hashes = [...trust.values()].map((state) => state.trustedHash)
      expect(hashes).toContain(sessionStartHash('t'))
      expect(hashes).not.toContain(sessionStartHash('u2'))
      expect(hashes).not.toContain(recordedMcpHash)
    }
  })

  it('never writes a disabled copy of a moved duplicate hook as enabled', () => {
    const systemToml = join(systemHome(), 'config.toml')
    writeSystemSessionStart(['x', 'y', 'r', 'r'].map(commandGroup))
    upsertHookTrustEntries(
      systemToml,
      ['x', 'y', 'r', 'r'].map((command, groupIndex) =>
        sessionStartApproval(systemHome(), groupIndex, command, groupIndex !== 3)
      )
    )
    runPass(runtimeHome())

    writeSystemSessionStart(['r', 'r', 's'].map(commandGroup))
    runPass(runtimeHome())
    // The runtime home mirrors both copies of r as one hook.
    approveSessionStartInRuntime(1, 's')
    runPass(runtimeHome())

    const trust = readHookTrustEntries(systemToml)
    const stateAt = (groupIndex: number) =>
      trust.get(`${join(systemHome(), 'hooks.json')}:session_start:${groupIndex}:0`)
    expect(stateAt(2)).toEqual({ trustedHash: sessionStartHash('s'), enabled: true })
    expect(
      [...trust.values()].filter((state) => state.trustedHash === sessionStartHash('r'))
    ).toEqual([{ trustedHash: sessionStartHash('r'), enabled: false }])
  })

  it.each([
    {
      ambiguity: 'has a disabled copy',
      before: ['x', 'r', 'a', 's'],
      after: ['r', 'a', 's2'],
      leftovers: [{ groupIndex: 5, command: 'r', enabled: false }],
      approvals: [{ groupIndex: 2, command: 's2' }]
    },
    {
      ambiguity: 'is listed twice',
      before: ['x', 'y', 'r', 'r', 'a', 'b'],
      after: ['r', 'r', 'a', 'b', 'p', 'q'],
      leftovers: [],
      // The runtime home mirrors both copies of r as one hook.
      approvals: [
        { groupIndex: 3, command: 'p' },
        { groupIndex: 4, command: 'q' }
      ]
    }
  ])(
    'keeps the approval of a moved hook that $ambiguity',
    ({ before, after, leftovers, approvals }) => {
      const systemToml = join(systemHome(), 'config.toml')
      writeSystemSessionStart(before.map(commandGroup))
      upsertHookTrustEntries(systemToml, [
        ...before.map((command, groupIndex) =>
          sessionStartApproval(systemHome(), groupIndex, command, true)
        ),
        ...leftovers.map(({ groupIndex, command, enabled }) =>
          sessionStartApproval(systemHome(), groupIndex, command, enabled)
        )
      ])
      runPass(runtimeHome())

      writeSystemSessionStart(after.map(commandGroup))
      runPass(runtimeHome())
      for (const { groupIndex, command } of approvals) {
        approveSessionStartInRuntime(groupIndex, command)
      }
      runPass(runtimeHome())

      const approvedR = { trustedHash: sessionStartHash('r'), enabled: true }
      const runtimeTrust = readHookTrustEntries(join(runtimeHome(), 'config.toml'))
      expect(runtimeTrust.get(`${join(runtimeHome(), 'hooks.json')}:session_start:0:0`)).toEqual(
        approvedR
      )
      expect([...readHookTrustEntries(systemToml).values()]).toContainEqual(approvedR)
      for (const { groupIndex, command } of approvals) {
        expect(
          runtimeTrust.get(`${join(runtimeHome(), 'hooks.json')}:session_start:${groupIndex}:0`)
        ).toEqual({ trustedHash: sessionStartHash(command), enabled: true })
      }
    }
  )

  it('keeps the hash Codex stored for a hook with a field missing from the Orca hash', () => {
    const codexHash = 'sha256:codex-computed'
    const systemToml = join(systemHome(), 'config.toml')
    writeSystemSessionStart([
      { hooks: [{ type: 'command', command: 'r', additionalContextLimit: 5000 }] },
      commandGroup('n')
    ])
    upsertHookTrustEntries(systemToml, [
      { ...sessionStartApproval(systemHome(), 0, 'r', true), trustedHash: codexHash },
      sessionStartApproval(systemHome(), 1, 'r', true)
    ])
    runPass(runtimeHome())
    approveSessionStartInRuntime(1, 'n')
    runPass(runtimeHome())

    const trust = readHookTrustEntries(systemToml)
    const stateAt = (groupIndex: number) =>
      trust.get(`${join(systemHome(), 'hooks.json')}:session_start:${groupIndex}:0`)
    expect(stateAt(0)).toEqual({ trustedHash: codexHash, enabled: true })
    expect(stateAt(1)).toEqual({ trustedHash: sessionStartHash('n'), enabled: true })
  })

  it('keeps a moved approval whose extra field Codex leaves out of the hash', () => {
    const hookE = { hooks: [{ type: 'command', command: 'e', includeWorkspaceRoots: false }] }
    writeSystemSessionStart([commandGroup('x'), hookE, commandGroup('d')])
    upsertHookTrustEntries(
      join(systemHome(), 'config.toml'),
      ['x', 'e', 'd'].map((command, groupIndex) =>
        sessionStartApproval(systemHome(), groupIndex, command, true)
      )
    )
    runPass(runtimeHome())

    writeSystemSessionStart([hookE, commandGroup('d'), commandGroup('s')])
    runPass(runtimeHome())
    approveSessionStartInRuntime(2, 's')
    runPass(runtimeHome())

    const trust = readHookTrustEntries(join(runtimeHome(), 'config.toml'))
    for (const [groupIndex, command] of ['e', 'd', 's'].entries()) {
      expect(
        trust.get(`${join(runtimeHome(), 'hooks.json')}:session_start:${groupIndex}:0`)
      ).toEqual({ trustedHash: sessionStartHash(command), enabled: true })
    }
  })

  it('still promotes an approval when a moved hook has an inline approval at its new position', () => {
    const keyAt = (groupIndex: number) =>
      `${join(systemHome(), 'hooks.json')}:session_start:${groupIndex}:0`
    const systemToml = join(systemHome(), 'config.toml')
    writeSystemSessionStart(['r', 's'].map(commandGroup))
    writeFileSync(
      systemToml,
      `[hooks.state]\n${JSON.stringify(keyAt(0))} = { enabled = true, trusted_hash = "sha256:stale" }\n`
    )
    upsertHookTrustEntries(systemToml, [sessionStartApproval(systemHome(), 1, 'r', true)])
    runPass(runtimeHome())
    approveSessionStartInRuntime(1, 's')
    runPass(runtimeHome())

    const trust = readHookTrustEntries(systemToml)
    expect(trust.get(keyAt(1))).toEqual({ trustedHash: sessionStartHash('s'), enabled: true })
    expect(trust.get(keyAt(0))).toEqual({ trustedHash: 'sha256:stale', enabled: true })
  })
})

describe.each(['refresh', 'install'] as const)('guarded %s pass', (mode) => {
  const runPass = () =>
    runCodexHookPassRequest({
      ...(mode === 'install'
        ? { mode, runtimeHomePath: runtimeHome(), hashes: {} }
        : { mode, runtimeHomePath: runtimeHome() }),
      configMirror: null,
      observation: null
    })

  it('promotes an approval Codex saved mid-pass on the conflict retry', async () => {
    setSystemHookEnabled(false)
    await runPass()

    const approved = runtimeConfigWithInOrcaApproval()
    race.afterPromotion = () => writeFileSync(join(runtimeHome(), 'config.toml'), approved)
    await runPass()

    expect(systemHookEnabled()).toBe(true)
  })

  it('replaces unreadable provenance without promoting from it', async () => {
    setSystemHookEnabled(false)
    await runPass()

    const provenancePath = getProvenancePath(runtimeHome())
    // Were it readable, this empty provenance would make the in-Orca approval below promotable.
    writeFileSync(provenancePath, JSON.stringify({ version: 2, entries: {} }))
    writeFileSync(join(runtimeHome(), 'config.toml'), runtimeConfigWithInOrcaApproval())
    unreadable.path = provenancePath
    const result = await runPass()

    expect(result.effects).toEqual({ kind: 'written', complete: true })
    expect(systemHookEnabled()).toBe(false)
    const replaced = JSON.parse(readFileSync(provenancePath, 'utf-8'))
    expect(replaced.version).toBe(2)
    expect(Object.values(replaced.entries)).toEqual([
      { trustedHash: expect.any(String), enabled: false }
    ])
  })
})
