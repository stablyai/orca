import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import {
  claudeKeptBotProviderMatches,
  claudeRelayKeepFor,
  type ClaudeRelayBotProviderBinding
} from './claude-relay-kept-mode'
import { openKeptClaudeAgentConnection } from './claude-kept-agent-connection'
import type { ClaudeStreamJsonLaunch } from '../claude-stream-json-connection'
import type { RelayedProviderProcess } from '../../provider-relay/app-provider-relays'

function childWithNote(launchNote: string | undefined): RelayedProviderChild {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test inspects only attachResult.launchNote and dropHeldOutput.
  return {
    attachResult: { kept: [], launchNote },
    dropHeldOutput: vi.fn()
  } as unknown as RelayedProviderChild
}

describe('Claude relay keep note and reattach isolation for Bot providers (M3)', () => {
  it('encodes authMode, providerId, and configVersion in keep note and detects binding changes', () => {
    const provV1: ClaudeRelayBotProviderBinding = {
      authMode: 'provider',
      providerId: 'prov-alpha',
      configVersion: 1
    }
    const provV2: ClaudeRelayBotProviderBinding = {
      authMode: 'provider',
      providerId: 'prov-alpha',
      configVersion: 2
    }
    const provOther: ClaudeRelayBotProviderBinding = {
      authMode: 'provider',
      providerId: 'prov-beta',
      configVersion: 1
    }
    const hostDefault: ClaudeRelayBotProviderBinding = { authMode: 'host_default' }

    const keepV1 = claudeRelayKeepFor(['--permission-mode=default'], 'tools-abc', provV1)
    expect(keepV1.note).toContain('bot-provider=provider:prov-alpha:1')

    const keepHost = claudeRelayKeepFor(['--permission-mode=default'], 'tools-abc', hostDefault)
    expect(keepHost.note).toContain('bot-provider=host_default')

    const childV1 = childWithNote(keepV1.note)
    expect(claudeKeptBotProviderMatches(childV1, provV1)).toBe(true)
    expect(claudeKeptBotProviderMatches(childV1, provV2)).toBe(false)
    expect(claudeKeptBotProviderMatches(childV1, provOther)).toBe(false)
    expect(claudeKeptBotProviderMatches(childV1, hostDefault)).toBe(false)

    const legacyChild = childWithNote('tools=tools-abc')
    expect(claudeKeptBotProviderMatches(legacyChild, hostDefault)).toBe(true)
    expect(claudeKeptBotProviderMatches(legacyChild, provV1)).toBe(false)
  })

  it('refuses reattaching and closes the old kept relay process when provider binding changed (M3)', async () => {
    const keepV1 = claudeRelayKeepFor(['--permission-mode=default'], 'tools-1', {
      authMode: 'provider',
      providerId: 'prov-alpha',
      configVersion: 1
    })
    const closeWriter = vi.fn(async () => ({ root: 'exited' as const, tree: 'exited' as const }))
    const child = childWithNote(keepV1.note)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test only drives the binding mismatch retirement branch.
    const relayed = {
      child,
      managed: { rootVerdict: 'exited', closeWriter },
      reattached: true
    } as unknown as RelayedProviderProcess

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ClaudeStreamJsonLaunch fields for reattach check.
    const launch = {
      pathToClaudeCodeExecutable: '/usr/local/bin/claude',
      cwd: '/tmp/bot-home',
      options: {},
      botProviderBinding: {
        authMode: 'provider',
        providerId: 'prov-alpha',
        configVersion: 2
      }
    } as unknown as ClaudeStreamJsonLaunch

    const reattached = await openKeptClaudeAgentConnection(
      'chat-m3',
      launch,
      {},
      undefined,
      async () => relayed
    )
    expect(reattached).toBeNull()
    expect(closeWriter).toHaveBeenCalledTimes(1)
  })

  it('redacts provider API key from kept relay connection exit stderr via claudeStreamJsonExitError (N4b)', async () => {
    const fakeKey = 'gw_live_kept_relay_secret_123456'
    const anthropicKey = 'sk-ant-api03-KEPTEXITSECRET9999'
    const keepV1 = claudeRelayKeepFor([], 'tools-n4b', {
      authMode: 'provider',
      providerId: 'prov-n4b',
      configVersion: 1
    })
    const stdout = Object.assign(new PassThrough(), {
      relayRecords: {
        claim: vi.fn(),
        taken: vi.fn()
      }
    })
    const stdin = new PassThrough()
    const exitListeners: (() => void)[] = []

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal kept child surface needed to drive onEnd exit handling.
    const child = {
      pid: 4242,
      handedOff: false,
      stdin,
      stdout,
      initializeLine: null,
      kept: { drop: vi.fn() },
      attachResult: { kept: [], launchNote: keepV1.note },
      dropHeldOutput: vi.fn(),
      releaseOutput: vi.fn()
    } as unknown as RelayedProviderChild

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal managed handle exposing stderrTail and onExit.
    const relayed = {
      child,
      managed: {
        rootVerdict: 'live',
        exitStatus: { code: 1, signal: null },
        stderrTail: () =>
          `API failed for task-runner-configuration with ${fakeKey} and ${anthropicKey}`,
        onExit: (cb: () => void) => {
          exitListeners.push(cb)
        },
        closeWriter: vi.fn(async () => ({ root: 'exited' as const, tree: 'exited' as const }))
      },
      reattached: true
    } as unknown as RelayedProviderProcess

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal launch with provider binding and injected key.
    const launch = {
      pathToClaudeCodeExecutable: '/usr/local/bin/claude',
      cwd: '/tmp/bot-n4b',
      options: {},
      env: { ANTHROPIC_API_KEY: fakeKey },
      botProviderBinding: {
        authMode: 'provider',
        providerId: 'prov-n4b',
        configVersion: 1
      }
    } as unknown as ClaudeStreamJsonLaunch

    const connection = await openKeptClaudeAgentConnection(
      'chat-n4b',
      launch,
      {},
      undefined,
      async () => relayed
    )
    expect(connection).not.toBeNull()

    stdout.end()
    for (const listener of exitListeners) {
      listener()
    }
    const exitError = await connection!.exited
    if (!exitError) {
      throw new Error('Expected kept relay connection exit error')
    }

    expect(exitError.message).not.toContain(fakeKey)
    expect(exitError.message).not.toContain(anthropicKey)
    expect(exitError.message).toContain('[REDACTED]')
    expect(exitError.message).toContain('task-runner-configuration')
  })
})
