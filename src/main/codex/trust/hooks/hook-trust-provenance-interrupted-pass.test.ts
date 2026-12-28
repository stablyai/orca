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

  it('keeps shifted trusted hooks trusted when promoting another hook overwrites their old position', () => {
    const hookX = { type: 'command', command: 'echo hook-x' }
    const hookR = { type: 'command', command: 'echo hook-r' }
    const hookS = { type: 'command', command: 'echo hook-s' }
    const hookSEdited = { type: 'command', command: 'echo hook-s-v2' }
    const hookT = { type: 'command', command: 'echo hook-t' }
    const hookU = { type: 'command', command: 'echo hook-u' }
    const hookUEdited = { type: 'command', command: 'echo hook-u-v2' }
    const revokedMcp = { type: 'mcp_tool', server: 'demo', tool: 'audit' }
    const recordedMcpHash = 'sha256:recorded-mcp-approval'
    const systemHooksPath = join(systemHome(), 'hooks.json')
    const runtimeHooksPath = join(runtimeHome(), 'hooks.json')
    const entryFor = (sourcePath: string, groupIndex: number, command: string) => ({
      sourcePath,
      eventLabel: 'session_start' as const,
      groupIndex,
      handlerIndex: 0,
      command
    })

    // Initial layout: [X, R(disabled), S, T, U, mcp] all approved in ~/.codex.
    writeFileSync(
      systemHooksPath,
      JSON.stringify({
        hooks: {
          SessionStart: [
            { hooks: [hookX] },
            { hooks: [hookR] },
            { hooks: [hookS] },
            { hooks: [hookT] },
            { hooks: [hookU] },
            { hooks: [revokedMcp] }
          ]
        }
      })
    )
    upsertHookTrustEntries(join(systemHome(), 'config.toml'), [
      {
        ...entryFor(systemHooksPath, 0, hookX.command),
        trustedHash: computeCodexTrustedHash(entryFor(systemHooksPath, 0, hookX.command)),
        enabled: true
      },
      {
        ...entryFor(systemHooksPath, 1, hookR.command),
        trustedHash: computeCodexTrustedHash(entryFor(systemHooksPath, 1, hookR.command)),
        enabled: false
      },
      {
        ...entryFor(systemHooksPath, 2, hookS.command),
        trustedHash: computeCodexTrustedHash(entryFor(systemHooksPath, 2, hookS.command)),
        enabled: true
      },
      {
        ...entryFor(systemHooksPath, 3, hookT.command),
        trustedHash: computeCodexTrustedHash(entryFor(systemHooksPath, 3, hookT.command)),
        enabled: true
      },
      {
        ...entryFor(systemHooksPath, 4, hookU.command),
        trustedHash: computeCodexTrustedHash(entryFor(systemHooksPath, 4, hookU.command)),
        enabled: true
      },
      {
        sourcePath: systemHooksPath,
        eventLabel: 'session_start',
        groupIndex: 5,
        handlerIndex: 0,
        trustedHash: recordedMcpHash,
        enabled: true
      }
    ])
    runPass(runtimeHome())

    // Revoke the mcp_tool approval in ~/.codex, remove X, and edit S and U so R shifts to 0 and S' to 1.
    writeFileSync(join(systemHome(), 'config.toml'), 'model = "m"\n')
    upsertHookTrustEntries(join(systemHome(), 'config.toml'), [
      {
        ...entryFor(systemHooksPath, 0, hookX.command),
        trustedHash: computeCodexTrustedHash(entryFor(systemHooksPath, 0, hookX.command)),
        enabled: true
      },
      {
        ...entryFor(systemHooksPath, 1, hookR.command),
        trustedHash: computeCodexTrustedHash(entryFor(systemHooksPath, 1, hookR.command)),
        enabled: false
      },
      {
        ...entryFor(systemHooksPath, 2, hookS.command),
        trustedHash: computeCodexTrustedHash(entryFor(systemHooksPath, 2, hookS.command)),
        enabled: true
      },
      {
        ...entryFor(systemHooksPath, 3, hookT.command),
        trustedHash: computeCodexTrustedHash(entryFor(systemHooksPath, 3, hookT.command)),
        enabled: true
      },
      {
        ...entryFor(systemHooksPath, 4, hookU.command),
        trustedHash: computeCodexTrustedHash(entryFor(systemHooksPath, 4, hookU.command)),
        enabled: true
      }
    ])
    writeFileSync(
      systemHooksPath,
      JSON.stringify({
        hooks: {
          SessionStart: [
            { hooks: [hookR] },
            { hooks: [hookSEdited] },
            { hooks: [hookT] },
            { hooks: [hookUEdited] },
            { hooks: [revokedMcp] }
          ]
        }
      })
    )
    runPass(runtimeHome())

    // Approve S' in the managed runtime home (group 1).
    const runtimeSEdited = entryFor(runtimeHooksPath, 1, hookSEdited.command)
    const hashSEdited = computeCodexTrustedHash(runtimeSEdited)
    upsertHookTrustEntries(join(runtimeHome(), 'config.toml'), [
      { ...runtimeSEdited, trustedHash: hashSEdited, enabled: true }
    ])

    // Next pass promotes S' into system slot 1 without losing R's hash or trusting U' / revokedMcp.
    runPass(runtimeHome())

    const hashR = computeCodexTrustedHash(entryFor(systemHooksPath, 0, hookR.command))
    const hashT = computeCodexTrustedHash(entryFor(systemHooksPath, 2, hookT.command))
    const hashUEdited = computeCodexTrustedHash(entryFor(systemHooksPath, 3, hookUEdited.command))
    const runtimeTrust = readHookTrustEntries(join(runtimeHome(), 'config.toml'))
    expect(runtimeTrust.get(`${runtimeHooksPath}:session_start:0:0`)).toEqual({
      trustedHash: hashR,
      enabled: false
    })
    expect(runtimeTrust.get(`${runtimeHooksPath}:session_start:1:0`)).toEqual({
      trustedHash: hashSEdited,
      enabled: true
    })
    expect(runtimeTrust.get(`${runtimeHooksPath}:session_start:2:0`)).toEqual({
      trustedHash: hashT,
      enabled: true
    })
    expect(runtimeTrust.get(`${runtimeHooksPath}:session_start:3:0`)?.trustedHash).not.toBe(
      hashUEdited
    )
    expect([...runtimeTrust.values()].map((state) => state.trustedHash)).not.toContain(
      recordedMcpHash
    )

    const systemTrust = readHookTrustEntries(join(systemHome(), 'config.toml'))
    expect(systemTrust.get(`${systemHooksPath}:session_start:0:0`)).toEqual({
      trustedHash: hashR,
      enabled: false
    })
    expect(systemTrust.get(`${systemHooksPath}:session_start:1:0`)).toEqual({
      trustedHash: hashSEdited,
      enabled: true
    })
    expect(systemTrust.get(`${systemHooksPath}:session_start:3:0`)?.trustedHash).not.toBe(
      hashUEdited
    )
    expect([...systemTrust.values()].map((state) => state.trustedHash)).not.toContain(
      recordedMcpHash
    )
  })

  it('preserves a multi-hop chain of shifted command hook hashes on promotion', () => {
    const hookA = { type: 'command', command: 'echo chain-a' }
    const hookB = { type: 'command', command: 'echo chain-b' }
    const hookC = { type: 'command', command: 'echo chain-c' }
    const hookD = { type: 'command', command: 'echo chain-d' }
    const systemHooksPath = join(systemHome(), 'hooks.json')
    const runtimeHooksPath = join(runtimeHome(), 'hooks.json')
    const entryFor = (sourcePath: string, groupIndex: number, command: string) => ({
      sourcePath,
      eventLabel: 'session_start' as const,
      groupIndex,
      handlerIndex: 0,
      command
    })

    writeFileSync(
      systemHooksPath,
      JSON.stringify({
        hooks: { SessionStart: [{ hooks: [hookA] }, { hooks: [hookB] }, { hooks: [hookC] }] }
      })
    )
    upsertHookTrustEntries(join(systemHome(), 'config.toml'), [
      {
        ...entryFor(systemHooksPath, 0, hookA.command),
        trustedHash: computeCodexTrustedHash(entryFor(systemHooksPath, 0, hookA.command)),
        enabled: true
      },
      {
        ...entryFor(systemHooksPath, 1, hookB.command),
        trustedHash: computeCodexTrustedHash(entryFor(systemHooksPath, 1, hookB.command)),
        enabled: true
      },
      {
        ...entryFor(systemHooksPath, 2, hookC.command),
        trustedHash: computeCodexTrustedHash(entryFor(systemHooksPath, 2, hookC.command)),
        enabled: true
      }
    ])
    runPass(runtimeHome())

    // Rotate [A, B, C] -> [B, C, D, A] so approving D at slot 2 cascades through slots 1 -> 0 -> 3.
    writeFileSync(
      systemHooksPath,
      JSON.stringify({
        hooks: {
          SessionStart: [
            { hooks: [hookB] },
            { hooks: [hookC] },
            { hooks: [hookD] },
            { hooks: [hookA] }
          ]
        }
      })
    )
    runPass(runtimeHome())

    const runtimeD = entryFor(runtimeHooksPath, 2, hookD.command)
    const hashD = computeCodexTrustedHash(runtimeD)
    upsertHookTrustEntries(join(runtimeHome(), 'config.toml'), [
      { ...runtimeD, trustedHash: hashD, enabled: true }
    ])
    runPass(runtimeHome())

    const runtimeTrust = readHookTrustEntries(join(runtimeHome(), 'config.toml'))
    expect(runtimeTrust.get(`${runtimeHooksPath}:session_start:0:0`)).toEqual({
      trustedHash: computeCodexTrustedHash(entryFor(systemHooksPath, 0, hookB.command)),
      enabled: true
    })
    expect(runtimeTrust.get(`${runtimeHooksPath}:session_start:1:0`)).toEqual({
      trustedHash: computeCodexTrustedHash(entryFor(systemHooksPath, 1, hookC.command)),
      enabled: true
    })
    expect(runtimeTrust.get(`${runtimeHooksPath}:session_start:2:0`)).toEqual({
      trustedHash: hashD,
      enabled: true
    })
    expect(runtimeTrust.get(`${runtimeHooksPath}:session_start:3:0`)).toEqual({
      trustedHash: computeCodexTrustedHash(entryFor(systemHooksPath, 3, hookA.command)),
      enabled: true
    })
  })

  it('preserves a displaced approval in place when its destination slot uses an inline TOML entry', () => {
    const hookR = { type: 'command', command: 'echo inline-r' }
    const hookS = { type: 'command', command: 'echo inline-s' }
    const systemHooksPath = join(systemHome(), 'hooks.json')
    const runtimeHooksPath = join(runtimeHome(), 'hooks.json')
    const entryFor = (sourcePath: string, groupIndex: number, command: string) => ({
      sourcePath,
      eventLabel: 'session_start' as const,
      groupIndex,
      handlerIndex: 0,
      command
    })
    const hashR = computeCodexTrustedHash(entryFor(systemHooksPath, 0, hookR.command))
    const slot0Key = `${systemHooksPath}:session_start:0:0`
    const slot1Key = `${systemHooksPath}:session_start:1:0`

    // Current hooks are [R, S]; slot 0 holds an old inline approval and slot 1 holds R's approval table.
    writeFileSync(
      systemHooksPath,
      JSON.stringify({
        hooks: { SessionStart: [{ hooks: [hookR] }, { hooks: [hookS] }] }
      })
    )
    writeFileSync(
      join(systemHome(), 'config.toml'),
      [
        'model = "m"',
        '',
        '[hooks.state]',
        `"${slot0Key}" = { enabled = true, trusted_hash = "sha256:stale-slot-0" }`,
        '',
        `[hooks.state."${slot1Key}"]`,
        'enabled = false',
        `trusted_hash = "${hashR}"`,
        ''
      ].join('\n')
    )
    runPass(runtimeHome())

    // Approve S at runtime slot 1.
    const runtimeS = entryFor(runtimeHooksPath, 1, hookS.command)
    const hashS = computeCodexTrustedHash(runtimeS)
    upsertHookTrustEntries(join(runtimeHome(), 'config.toml'), [
      { ...runtimeS, trustedHash: hashS, enabled: true }
    ])

    runPass(runtimeHome())

    const writtenSystemToml = readFileSync(join(systemHome(), 'config.toml'), 'utf-8')
    // Slot 0 stays inline with R's preserved trust and slot 1 stays a regular table with S's approval.
    expect(writtenSystemToml).toContain(
      `"${slot0Key}" = { enabled = false, trusted_hash = "${hashR}" }`
    )
    expect(writtenSystemToml).not.toContain(`[hooks.state."${slot0Key}"]`)
    expect(writtenSystemToml).toContain(
      `[hooks.state."${slot1Key}"]\nenabled = true\ntrusted_hash = "${hashS}"`
    )

    const systemTrust = readHookTrustEntries(join(systemHome(), 'config.toml'))
    expect(systemTrust.get(slot0Key)).toEqual({ trustedHash: hashR, enabled: false })
    expect(systemTrust.get(slot1Key)).toEqual({ trustedHash: hashS, enabled: true })

    const runtimeTrust = readHookTrustEntries(join(runtimeHome(), 'config.toml'))
    expect(runtimeTrust.get(`${runtimeHooksPath}:session_start:0:0`)).toEqual({
      trustedHash: hashR,
      enabled: false
    })
    expect(runtimeTrust.get(`${runtimeHooksPath}:session_start:1:0`)).toEqual({
      trustedHash: hashS,
      enabled: true
    })
  })

  it('preserves displaced approvals across dotted-key and inline slots in a multi-hop chain', () => {
    const hookA = { type: 'command', command: 'echo mixed-chain-a' }
    const hookB = { type: 'command', command: 'echo mixed-chain-b' }
    const hookC = { type: 'command', command: 'echo mixed-chain-c' }
    const systemHooksPath = join(systemHome(), 'hooks.json')
    const runtimeHooksPath = join(runtimeHome(), 'hooks.json')
    const entryFor = (sourcePath: string, groupIndex: number, command: string) => ({
      sourcePath,
      eventLabel: 'session_start' as const,
      groupIndex,
      handlerIndex: 0,
      command
    })
    const hashA = computeCodexTrustedHash(entryFor(systemHooksPath, 0, hookA.command))
    const hashB = computeCodexTrustedHash(entryFor(systemHooksPath, 1, hookB.command))
    const slot0Key = `${systemHooksPath}:session_start:0:0`
    const slot1Key = `${systemHooksPath}:session_start:1:0`
    const slot2Key = `${systemHooksPath}:session_start:2:0`

    // Current hooks are [A, B, C]; slot 0 is dotted (stale), slot 1 is inline (holds A), slot 2 is table (holds B).
    writeFileSync(
      systemHooksPath,
      JSON.stringify({
        hooks: { SessionStart: [{ hooks: [hookA] }, { hooks: [hookB] }, { hooks: [hookC] }] }
      })
    )
    writeFileSync(
      join(systemHome(), 'config.toml'),
      [
        'model = "m"',
        '',
        '[hooks.state]',
        `"${slot0Key}".enabled = true`,
        `"${slot0Key}".trusted_hash = "sha256:stale-0"`,
        `"${slot1Key}" = { enabled = true, trusted_hash = "${hashA}" }`,
        '',
        `[hooks.state."${slot2Key}"]`,
        'enabled = false',
        `trusted_hash = "${hashB}"`,
        ''
      ].join('\n')
    )
    runPass(runtimeHome())

    // Approve C at slot 2 -> displaces B to slot 1 (inline) -> displaces A to slot 0 (dotted).
    const runtimeC = entryFor(runtimeHooksPath, 2, hookC.command)
    const hashC = computeCodexTrustedHash(runtimeC)
    upsertHookTrustEntries(join(runtimeHome(), 'config.toml'), [
      { ...runtimeC, trustedHash: hashC, enabled: true }
    ])
    runPass(runtimeHome())

    const writtenSystemToml = readFileSync(join(systemHome(), 'config.toml'), 'utf-8')
    expect(writtenSystemToml).toContain(`"${slot0Key}".enabled = true`)
    expect(writtenSystemToml).toContain(`"${slot0Key}".trusted_hash = "${hashA}"`)
    expect(writtenSystemToml).toContain(
      `"${slot1Key}" = { enabled = false, trusted_hash = "${hashB}" }`
    )
    expect(writtenSystemToml).toContain(
      `[hooks.state."${slot2Key}"]\nenabled = true\ntrusted_hash = "${hashC}"`
    )

    const runtimeTrust = readHookTrustEntries(join(runtimeHome(), 'config.toml'))
    expect(runtimeTrust.get(`${runtimeHooksPath}:session_start:0:0`)).toEqual({
      trustedHash: hashA,
      enabled: true
    })
    expect(runtimeTrust.get(`${runtimeHooksPath}:session_start:1:0`)).toEqual({
      trustedHash: hashB,
      enabled: false
    })
    expect(runtimeTrust.get(`${runtimeHooksPath}:session_start:2:0`)).toEqual({
      trustedHash: hashC,
      enabled: true
    })
  })

  it('still promotes a valid approval when a displaced destination slot holds an uneditable non-table value', () => {
    const hookR = { type: 'command', command: 'echo scalar-r' }
    const hookS = { type: 'command', command: 'echo scalar-s' }
    const systemHooksPath = join(systemHome(), 'hooks.json')
    const runtimeHooksPath = join(runtimeHome(), 'hooks.json')
    const entryFor = (sourcePath: string, groupIndex: number, command: string) => ({
      sourcePath,
      eventLabel: 'session_start' as const,
      groupIndex,
      handlerIndex: 0,
      command
    })
    const hashR = computeCodexTrustedHash(entryFor(systemHooksPath, 0, hookR.command))
    const slot0Key = `${systemHooksPath}:session_start:0:0`
    const slot1Key = `${systemHooksPath}:session_start:1:0`

    writeFileSync(
      systemHooksPath,
      JSON.stringify({
        hooks: { SessionStart: [{ hooks: [hookR] }, { hooks: [hookS] }] }
      })
    )
    writeFileSync(
      join(systemHome(), 'config.toml'),
      [
        'model = "m"',
        '',
        '[hooks.state]',
        `"${slot0Key}" = "legacy-scalar"`,
        '',
        `[hooks.state."${slot1Key}"]`,
        'enabled = true',
        `trusted_hash = "${hashR}"`,
        ''
      ].join('\n')
    )
    runPass(runtimeHome())

    const runtimeS = entryFor(runtimeHooksPath, 1, hookS.command)
    const hashS = computeCodexTrustedHash(runtimeS)
    upsertHookTrustEntries(join(runtimeHome(), 'config.toml'), [
      { ...runtimeS, trustedHash: hashS, enabled: true }
    ])
    runPass(runtimeHome())

    const systemTrust = readHookTrustEntries(join(systemHome(), 'config.toml'))
    expect(systemTrust.get(slot1Key)).toEqual({ trustedHash: hashS, enabled: true })
    const runtimeTrust = readHookTrustEntries(join(runtimeHome(), 'config.toml'))
    expect(runtimeTrust.get(`${runtimeHooksPath}:session_start:1:0`)).toEqual({
      trustedHash: hashS,
      enabled: true
    })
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
