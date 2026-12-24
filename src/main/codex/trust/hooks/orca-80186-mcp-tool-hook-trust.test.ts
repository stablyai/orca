import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type * as NodeOs from 'node:os'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CodexTrustEntry } from '../toml/config-toml-trust'

const { homedirMock, getPathMock } = vi.hoisted(() => ({
  homedirMock: vi.fn<() => string>(),
  getPathMock: vi.fn<(name: string) => string>()
}))

vi.mock('electron', () => ({ app: { getPath: getPathMock } }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

const realFs = await vi.importActual<typeof NodeFs>('node:fs')

const { computeCodexTrustKey, computeCodexTrustedHash } =
  await import('../identity/codex-trust-identity')
const { upsertHookTrustEntries, readHookTrustEntries } = await import('../toml/config-toml-trust')
const { createCodexHookTrustEntry, getCodexHookTrustSignature } =
  await import('../../hooks/definitions/codex-hook-identity')
const { snapshotCodexRuntimeHookTrustProvenance } = await import('./hook-trust-promotion')
const { writeCodexRuntimeUserHookRefreshEffects } =
  await import('../../hooks/installation/codex-hook-refresh-effects')

const MCP_HASH = `sha256:${'ab'.repeat(32)}`
const LOG_HASH = `sha256:${'11'.repeat(32)}`
const AUDIT_HASH = `sha256:${'22'.repeat(32)}`

const commandHook = { type: 'command' as const, command: 'echo hi' }
const mcpHook = { type: 'mcp_tool' as const, server: 'demo', tool: 'log' }
const mcpLogHook = { type: 'mcp_tool' as const, server: 'demo', tool: 'log' }
const mcpAuditHook = { type: 'mcp_tool' as const, server: 'demo', tool: 'audit' }
const twoMcpHooksJson = JSON.stringify({
  hooks: { PostToolUse: [{ hooks: [mcpLogHook] }, { hooks: [mcpAuditHook] }] }
})
const hooksJson = JSON.stringify({
  hooks: { PostToolUse: [{ hooks: [commandHook] }, { hooks: [mcpHook] }] }
})

let fakeHomeDir: string
let userDataDir: string
let previousUserDataPath: string | undefined

const systemHome = (): string => join(fakeHomeDir, '.codex')
const systemHooksPath = (): string => join(systemHome(), 'hooks.json')
const systemToml = (): string => join(systemHome(), 'config.toml')
const runtimeHome = (): string => join(userDataDir, 'codex-runtime-home', 'home')
const runtimeHooksPath = (): string => join(runtimeHome(), 'hooks.json')
const runtimeToml = (): string => join(runtimeHome(), 'config.toml')

const entryAt = (
  sourcePath: string,
  groupIndex: number,
  hook: typeof commandHook | typeof mcpHook
): CodexTrustEntry =>
  createCodexHookTrustEntry(sourcePath, 'PostToolUse', groupIndex, 0, { hooks: [hook] }, hook)!

beforeEach(() => {
  fakeHomeDir = mkdtempSync(join(tmpdir(), 'orca-80186-home-'))
  userDataDir = mkdtempSync(join(tmpdir(), 'orca-80186-data-'))
  previousUserDataPath = process.env.ORCA_USER_DATA_PATH
  process.env.ORCA_USER_DATA_PATH = userDataDir
  homedirMock.mockReturnValue(fakeHomeDir)
  getPathMock.mockImplementation((name: string) => {
    if (name === 'userData') {
      return userDataDir
    }
    throw new Error(`unexpected app.getPath(${name})`)
  })
  realFs.mkdirSync(systemHome(), { recursive: true })
  realFs.mkdirSync(runtimeHome(), { recursive: true })
  writeFileSync(systemHooksPath(), hooksJson, 'utf-8')
  writeFileSync(runtimeHooksPath(), hooksJson, 'utf-8')
  // Only the command hook starts approved in ~/.codex, matching the issue's starting state.
  upsertHookTrustEntries(systemToml(), [entryAt(systemHooksPath(), 0, commandHook)])
  upsertHookTrustEntries(runtimeToml(), [entryAt(runtimeHooksPath(), 0, commandHook)])
  // Orca's last pass wrote the runtime command approval before the user approved anything else.
  snapshotCodexRuntimeHookTrustProvenance(runtimeHome())
  // The user approves the mcp_tool hook in Orca; Codex recorded its verbatim hash.
  upsertHookTrustEntries(runtimeToml(), [
    { ...entryAt(runtimeHooksPath(), 1, mcpHook), trustedHash: MCP_HASH }
  ])
})

afterEach(() => {
  rmSync(fakeHomeDir, { recursive: true, force: true })
  rmSync(userDataDir, { recursive: true, force: true })
  if (previousUserDataPath === undefined) {
    delete process.env.ORCA_USER_DATA_PATH
  } else {
    process.env.ORCA_USER_DATA_PATH = previousUserDataPath
  }
  vi.clearAllMocks()
})

describe('mcp_tool hook approvals survive Orca-managed Codex homes (#80186)', () => {
  it('promotes the runtime approval verbatim into ~/.codex and keeps it across passes', () => {
    const first = writeCodexRuntimeUserHookRefreshEffects(runtimeHome())
    expect(first).toEqual({ kind: 'written', complete: true })

    const systemTrust = readHookTrustEntries(systemToml())
    expect(systemTrust.get(computeCodexTrustKey(entryAt(systemHooksPath(), 1, mcpHook)))).toEqual({
      enabled: true,
      trustedHash: MCP_HASH
    })

    // A second preparation must not un-trust the hook again.
    const second = writeCodexRuntimeUserHookRefreshEffects(runtimeHome())
    expect(second).toEqual({ kind: 'written', complete: true })

    const runtimeTrust = readHookTrustEntries(runtimeToml())
    expect(runtimeTrust.get(computeCodexTrustKey(entryAt(runtimeHooksPath(), 1, mcpHook)))).toEqual(
      {
        enabled: true,
        trustedHash: MCP_HASH
      }
    )
    // The command hook's approval is untouched throughout.
    expect(
      readHookTrustEntries(systemToml()).get(
        computeCodexTrustKey(entryAt(systemHooksPath(), 0, commandHook))
      )
    ).toEqual({
      enabled: true,
      trustedHash: computeCodexTrustedHash(entryAt(systemHooksPath(), 0, commandHook))
    })
  })
})

describe('commandless hook trust identity', () => {
  it('builds entries for mcp_tool hooks with an empty command', () => {
    expect(entryAt('/home/dev/.codex/hooks.json', 1, mcpHook).command).toBe('')
  })

  it('signs mcp_tool entries separately from command hooks', () => {
    const mcp = entryAt('/home/dev/.codex/hooks.json', 1, mcpHook)
    const command = entryAt('/home/dev/.codex/hooks.json', 0, commandHook)
    expect(getCodexHookTrustSignature(mcp)).toContain('"mcpTool":true')
    expect(getCodexHookTrustSignature(mcp)).not.toBe(getCodexHookTrustSignature(command))
    const otherEvent = createCodexHookTrustEntry(
      '/home/dev/.codex/hooks.json',
      'SessionStart',
      0,
      0,
      { hooks: [mcpHook] },
      mcpHook
    )!
    expect(getCodexHookTrustSignature(otherEvent)).not.toBe(getCodexHookTrustSignature(mcp))
  })

  it('signs two mcp_tool handlers on one event separately by server and tool', () => {
    const log = entryAt('/home/dev/.codex/hooks.json', 0, mcpLogHook)
    const audit = entryAt('/home/dev/.codex/hooks.json', 1, mcpAuditHook)
    expect(getCodexHookTrustSignature(log)).toContain('"tool":"log"')
    expect(getCodexHookTrustSignature(audit)).toContain('"tool":"audit"')
    expect(getCodexHookTrustSignature(log)).not.toBe(getCodexHookTrustSignature(audit))
  })

  it('promotes each mcp_tool handler of an event to its own system hash and holds it across passes', () => {
    writeFileSync(systemHooksPath(), twoMcpHooksJson, 'utf-8')
    writeFileSync(runtimeHooksPath(), twoMcpHooksJson, 'utf-8')
    const logEntry = entryAt(runtimeHooksPath(), 0, mcpLogHook)
    const auditEntry = entryAt(runtimeHooksPath(), 1, mcpAuditHook)
    upsertHookTrustEntries(runtimeToml(), [
      { ...logEntry, trustedHash: LOG_HASH },
      { ...auditEntry, trustedHash: AUDIT_HASH }
    ])

    const first = writeCodexRuntimeUserHookRefreshEffects(runtimeHome())
    expect(first).toEqual({ kind: 'written', complete: true })

    const systemTrust = readHookTrustEntries(systemToml())
    expect(
      systemTrust.get(computeCodexTrustKey(entryAt(systemHooksPath(), 0, mcpLogHook)))
    ).toEqual({ enabled: true, trustedHash: LOG_HASH })
    expect(
      systemTrust.get(computeCodexTrustKey(entryAt(systemHooksPath(), 1, mcpAuditHook)))
    ).toEqual({ enabled: true, trustedHash: AUDIT_HASH })

    const second = writeCodexRuntimeUserHookRefreshEffects(runtimeHome())
    expect(second).toEqual({ kind: 'written', complete: true })
    const systemTrustAfter = readHookTrustEntries(systemToml())
    expect(
      systemTrustAfter.get(computeCodexTrustKey(entryAt(systemHooksPath(), 0, mcpLogHook)))
    ).toEqual({ enabled: true, trustedHash: LOG_HASH })
    expect(
      systemTrustAfter.get(computeCodexTrustKey(entryAt(systemHooksPath(), 1, mcpAuditHook)))
    ).toEqual({ enabled: true, trustedHash: AUDIT_HASH })
  })

  it('refuses to invent a hash when Codex recorded none', () => {
    expect(() =>
      computeCodexTrustedHash({
        sourcePath: '/home/dev/.codex/hooks.json',
        eventLabel: 'post_tool_use',
        groupIndex: 1,
        handlerIndex: 0,
        command: ''
      })
    ).toThrow('requires the hash recorded by Codex')
    expect(
      computeCodexTrustedHash({
        sourcePath: '/home/dev/.codex/hooks.json',
        eventLabel: 'post_tool_use',
        groupIndex: 1,
        handlerIndex: 0,
        command: '',
        trustedHash: MCP_HASH
      })
    ).toBe(MCP_HASH)
  })
})
