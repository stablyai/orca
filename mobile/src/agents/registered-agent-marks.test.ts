import React from 'react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) }
}))
import { syncRegisteredStructuredAgentLabels } from '#shared/agent-status/presentation/custom-agent-label-registry'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { hostReadClient } from '../query/host-read-client'
import { scopeRpcClientToExecutionHost } from '../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { peerBoundRpcClient } from '../worktree/execution-hosts/peer-bound-rpc-client'
import { serverRouteRpcClient } from '../worktree/execution-hosts/server-route-rpc-client'
import { readMobileRegisteredAgents } from '../session/native-chat/agent-session/use-mobile-registered-agent'
import { mobileAgentHostKey, UNRESOLVED_MOBILE_AGENT_HOST } from './mobile-agent-host-context'
import { formatMobileAgentTypeLabel, mobileTuiAgentLabel } from './mobile-tui-agents'
import { botAgentLabel } from '../bots/core/mobile-bot-sheet-copy'
import { mobileStructuredSessionOpenMessage } from '../session/native-chat/agent-session/mobile-structured-session-open-message'
import {
  getRegisteredAgentMark,
  registeredAgentMarksVersion,
  rememberRegisteredAgentMarks
} from './registered-agent-marks'
import { useAutomationsAgentNames } from '../automations/automation-agent-reads'
import { AGENT_SESSION_AGENTS_METHOD } from '#shared/agent-session/agent-discovery/agent-session-registered-agents'

const BASE_CAPS = {
  rewind: false,
  compact: false,
  threadGoal: false,
  contextUsage: false,
  imagePrompts: false,
  steering: 'queue' as const,
  approvalEnforcement: 'orca' as const
}

function fakeClient(
  hostId: string,
  agentsByExecHost: Record<string, unknown[]> | unknown[]
): RpcClient {
  const scope = mobileAgentHostKey(hostId)
  return {
    sendRequest: async (_method, _params, options) => {
      const rawExec = options?.envelope?.executionHost
      const exec = typeof rawExec === 'string' ? rawExec : 'local'
      const agents = Array.isArray(agentsByExecHost)
        ? agentsByExecHost
        : (agentsByExecHost[exec] ?? [])
      return { id: '1', ok: true, result: { agents } }
    },
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1,
    getHostScope: () => scope,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
}

describe('mobileAgentHostKey normalization', () => {
  it('rejects empty paired host ids even with composite newline separators', () => {
    expect(mobileAgentHostKey(undefined)).toBeUndefined()
    expect(mobileAgentHostKey('')).toBeUndefined()
    expect(mobileAgentHostKey('   ')).toBeUndefined()
    expect(mobileAgentHostKey('\nlocal')).toBeUndefined()
    expect(mobileAgentHostKey(' \nruntime:srv-1')).toBeUndefined()
    expect(mobileAgentHostKey('\n')).toBeUndefined()
  })

  it('normalizes local and ssh execution hosts to paired desktop scope and canonicalizes runtime servers', () => {
    expect(mobileAgentHostKey('host-a')).toBe('host-a\nlocal')
    expect(mobileAgentHostKey('host-a', 'local')).toBe('host-a\nlocal')
    expect(mobileAgentHostKey('host-a', 'ssh:prod-box')).toBe('host-a\nlocal')
    expect(mobileAgentHostKey('host-a\nssh:prod-box')).toBe('host-a\nlocal')
    expect(mobileAgentHostKey('host-a', 'runtime:srv-1')).toBe('host-a\nruntime:srv-1')
    expect(mobileAgentHostKey('host-a', 'runtime:wsl:ubuntu')).toBe('host-a\nruntime:wsl%3Aubuntu')
    expect(mobileAgentHostKey('host-a\nlocal', 'runtime:srv-1')).toBe('host-a\nruntime:srv-1')
    expect(mobileAgentHostKey('host-a\nruntime:srv-1', 'local')).toBe('host-a\nlocal')
  })
})

describe('host-scoped mobile registered agent cache', () => {
  it('keeps colliding custom agent display names isolated across paired computers', async () => {
    const clientA = fakeClient('names-host-a', [
      { agent: 'my-acp-names', displayName: 'Work', custom: true, capabilities: BASE_CAPS }
    ])
    const clientB = fakeClient('names-host-b', [
      { agent: 'my-acp-names', displayName: 'Personal', custom: true, capabilities: BASE_CAPS }
    ])

    await readMobileRegisteredAgents(clientA)
    await readMobileRegisteredAgents(clientB)

    expect(mobileTuiAgentLabel('my-acp-names', 'names-host-a')).toBe('Work')
    expect(mobileTuiAgentLabel('my-acp-names', 'names-host-b')).toBe('Personal')
    expect(formatMobileAgentTypeLabel('my-acp-names', 'names-host-a')).toBe('Work')
    expect(formatMobileAgentTypeLabel('my-acp-names', 'names-host-b')).toBe('Personal')
  })

  it('keeps colliding custom agent logos isolated when Host A has no logo and Host B has one', async () => {
    const clientA = fakeClient('logos-host-a', [
      { agent: 'my-acp-logo', displayName: 'Work', custom: true, capabilities: BASE_CAPS }
    ])
    const clientB = fakeClient('logos-host-b', [
      {
        agent: 'my-acp-logo',
        displayName: 'Personal',
        iconUrl: 'https://b.example/logo.png',
        custom: true,
        capabilities: BASE_CAPS
      }
    ])

    await readMobileRegisteredAgents(clientA)
    await readMobileRegisteredAgents(clientB)

    const markA = getRegisteredAgentMark('my-acp-logo', 'logos-host-a')
    const markB = getRegisteredAgentMark('my-acp-logo', 'logos-host-b')

    expect(markA?.displayName).toBe('Work')
    expect(markA?.iconUrl).toBeUndefined()
    expect(markB?.displayName).toBe('Personal')
    expect(markB?.iconUrl).toBe('https://b.example/logo.png')
  })

  it('does not leak Host B name or logo or global registry entries to an unloaded Host A', async () => {
    const clientB = fakeClient('unloaded-host-b', [
      {
        agent: 'my-acp-unloaded',
        displayName: 'Personal',
        iconUrl: 'https://b.example/only-b.png',
        custom: true,
        capabilities: BASE_CAPS
      }
    ])
    syncRegisteredStructuredAgentLabels([
      { agent: 'my-acp-unloaded', displayName: 'Global Leak Name' }
    ])

    await readMobileRegisteredAgents(clientB)

    expect(mobileTuiAgentLabel('my-acp-unloaded', 'unloaded-host-a')).toBe('my-acp-unloaded')
    expect(formatMobileAgentTypeLabel('my-acp-unloaded', 'unloaded-host-a')).toBe('My ACP Unloaded')
    expect(getRegisteredAgentMark('my-acp-unloaded', 'unloaded-host-a')).toBeUndefined()
    expect(mobileTuiAgentLabel('my-acp-unloaded', 'unloaded-host-b')).toBe('Personal')
    expect(getRegisteredAgentMark('my-acp-unloaded', 'unloaded-host-b')?.iconUrl).toBe(
      'https://b.example/only-b.png'
    )
    syncRegisteredStructuredAgentLabels([])
  })

  it('separates a paired desktop from a relayed execution host on one wrapped client chain', async () => {
    const baseClient = fakeClient('relay-pair-host', {
      local: [
        {
          agent: 'my-acp-relay',
          displayName: 'Desktop ACP',
          iconUrl: 'https://desktop.example/logo.png',
          custom: true,
          capabilities: BASE_CAPS
        }
      ],
      'runtime:srv-1': [
        {
          agent: 'my-acp-relay',
          displayName: 'Server ACP',
          iconUrl: 'https://server.example/logo.png',
          custom: true,
          capabilities: BASE_CAPS
        }
      ]
    })
    const desktopRead = hostReadClient(baseClient)
    const serverScoped = hostReadClient(scopeRpcClientToExecutionHost(baseClient, 'runtime:srv-1'))
    const serverRouted = peerBoundRpcClient(
      serverRouteRpcClient(baseClient, 'runtime:srv-1'),
      'peer-fp-1'
    )

    expect(serverRouted.getHostScope?.()).toBe('relay-pair-host\nruntime:srv-1')

    await readMobileRegisteredAgents(desktopRead)
    await readMobileRegisteredAgents(serverScoped)

    const desktopScope = mobileAgentHostKey('relay-pair-host')
    const serverScope = mobileAgentHostKey('relay-pair-host', 'runtime:srv-1')

    expect(mobileTuiAgentLabel('my-acp-relay', desktopScope)).toBe('Desktop ACP')
    expect(getRegisteredAgentMark('my-acp-relay', desktopScope)?.iconUrl).toBe(
      'https://desktop.example/logo.png'
    )
    expect(mobileTuiAgentLabel('my-acp-relay', serverScope)).toBe('Server ACP')
    expect(getRegisteredAgentMark('my-acp-relay', serverScope)?.iconUrl).toBe(
      'https://server.example/logo.png'
    )
  })

  it('handles duplicate rows, unchanged refreshes, logo removal, and agent deletion cleanly', () => {
    const rowA = {
      agent: 'my-acp-refresh',
      displayName: 'Work',
      iconUrl: 'https://a.example/old.png',
      capabilities: BASE_CAPS
    }
    const rowB = {
      agent: 'my-acp-refresh',
      displayName: 'Personal',
      iconUrl: 'https://b.example/stay.png',
      capabilities: BASE_CAPS
    }
    rememberRegisteredAgentMarks([rowA, rowA], 'refresh-host-a')
    rememberRegisteredAgentMarks([rowB], 'refresh-host-b')

    const versionBBefore = registeredAgentMarksVersion('refresh-host-b')
    const versionABefore = registeredAgentMarksVersion('refresh-host-a')
    const globalBefore = registeredAgentMarksVersion()

    // Re-reading identical (even duplicated) data on Host A after Host B refreshes the unscoped
    // fallback back to Host A without bumping Host A's or Host B's per-host versions.
    rememberRegisteredAgentMarks([rowA, rowA], 'refresh-host-a')
    expect(registeredAgentMarksVersion('refresh-host-a')).toBe(versionABefore)
    expect(registeredAgentMarksVersion('refresh-host-b')).toBe(versionBBefore)
    expect(registeredAgentMarksVersion()).toBe(globalBefore + 1)
    expect(getRegisteredAgentMark('my-acp-refresh')?.displayName).toBe('Work')

    // A second identical refresh on Host A when unscoped fallback already matches is a complete no-op.
    const globalAfterSync = registeredAgentMarksVersion()
    rememberRegisteredAgentMarks([rowA, rowA], 'refresh-host-a')
    expect(registeredAgentMarksVersion('refresh-host-a')).toBe(versionABefore)
    expect(registeredAgentMarksVersion()).toBe(globalAfterSync)

    // Removing the logo on Host A clears it on Host A only.
    rememberRegisteredAgentMarks(
      [{ agent: 'my-acp-refresh', displayName: 'Work', capabilities: BASE_CAPS }],
      'refresh-host-a'
    )
    expect(registeredAgentMarksVersion('refresh-host-a')).toBe(versionABefore + 1)
    expect(registeredAgentMarksVersion('refresh-host-b')).toBe(versionBBefore)
    expect(getRegisteredAgentMark('my-acp-refresh', 'refresh-host-a')?.iconUrl).toBeUndefined()
    expect(getRegisteredAgentMark('my-acp-refresh', 'refresh-host-b')?.iconUrl).toBe(
      'https://b.example/stay.png'
    )

    // Removing the agent from Host A clears Host A's entry while leaving Host B intact.
    rememberRegisteredAgentMarks([], 'refresh-host-a')
    expect(getRegisteredAgentMark('my-acp-refresh', 'refresh-host-a')).toBeUndefined()
    expect(getRegisteredAgentMark('my-acp-refresh', 'refresh-host-b')?.displayName).toBe('Personal')
  })

  it('falls back to last-read only when host scope is omitted', () => {
    rememberRegisteredAgentMarks(
      [
        {
          agent: 'my-acp-unscoped',
          displayName: 'Fallback Agent',
          iconUrl: 'https://fallback.example/logo.png',
          capabilities: BASE_CAPS
        }
      ],
      'unscoped-host'
    )
    expect(mobileTuiAgentLabel('my-acp-unscoped')).toBe('Fallback Agent')
    expect(getRegisteredAgentMark('my-acp-unscoped')?.iconUrl).toBe(
      'https://fallback.example/logo.png'
    )
  })

  it('scopes structured session open failure messages to the given host instead of stale last-read marks', async () => {
    const clientA = fakeClient('open-msg-host-a', [
      { agent: 'my-acp-open', displayName: 'Work', custom: true, capabilities: BASE_CAPS }
    ])
    const clientB = fakeClient('open-msg-host-b', [
      { agent: 'my-acp-open', displayName: 'Personal', custom: true, capabilities: BASE_CAPS }
    ])

    await readMobileRegisteredAgents(clientA)
    await readMobileRegisteredAgents(clientB)

    const messageA = mobileStructuredSessionOpenMessage(
      'gone',
      'my-acp-open',
      undefined,
      undefined,
      undefined,
      clientA.getHostScope?.()
    )
    expect(messageA).toContain('Work')
    expect(messageA).not.toContain('Personal')

    const messageUnloaded = mobileStructuredSessionOpenMessage(
      'gone',
      'my-acp-open',
      undefined,
      undefined,
      undefined,
      mobileAgentHostKey('open-msg-host-c')
    )
    expect(messageUnloaded).toContain('My ACP Open')
    expect(messageUnloaded).not.toContain('Personal')
  })

  it('keeps UNRESOLVED_MOBILE_AGENT_HOST fail-closed against last-read marks and writes', () => {
    rememberRegisteredAgentMarks(
      [
        {
          agent: 'my-acp-sentinel',
          displayName: 'Computer A Work',
          iconUrl: 'https://a.example/logo.png',
          custom: true,
          capabilities: BASE_CAPS
        }
      ],
      'sentinel-host-a'
    )
    rememberRegisteredAgentMarks(
      [
        {
          agent: 'my-acp-sentinel',
          displayName: 'Should Not Store',
          iconUrl: 'https://bad.example/logo.png',
          custom: true,
          capabilities: BASE_CAPS
        }
      ],
      UNRESOLVED_MOBILE_AGENT_HOST
    )

    expect(mobileAgentHostKey(UNRESOLVED_MOBILE_AGENT_HOST)).toBe(UNRESOLVED_MOBILE_AGENT_HOST)
    expect(mobileAgentHostKey(UNRESOLVED_MOBILE_AGENT_HOST, 'runtime:srv-1')).toBe(
      UNRESOLVED_MOBILE_AGENT_HOST
    )
    expect(getRegisteredAgentMark('my-acp-sentinel', UNRESOLVED_MOBILE_AGENT_HOST)).toBeUndefined()
    expect(formatMobileAgentTypeLabel('my-acp-sentinel', UNRESOLVED_MOBILE_AGENT_HOST)).toBe(
      'My ACP Sentinel'
    )
    expect(botAgentLabel('my-acp-sentinel', UNRESOLVED_MOBILE_AGENT_HOST)).toBe('My ACP Sentinel')
    expect(botAgentLabel('claude', UNRESOLVED_MOBILE_AGENT_HOST)).toBe('Claude Code')
    expect(mobileTuiAgentLabel('my-acp-sentinel', UNRESOLVED_MOBILE_AGENT_HOST)).toBe(
      'my-acp-sentinel'
    )
    expect(registeredAgentMarksVersion(UNRESOLVED_MOBILE_AGENT_HOST)).toBe(0)
    // Ignored write must not clobber unscoped last-read marks either.
    expect(getRegisteredAgentMark('my-acp-sentinel')?.displayName).toBe('Computer A Work')
  })
})

describe('automations prime their host agent names', () => {
  const row = (agentId: string) => ({ automation: { agentId } })

  function probeClient(calls: string[]): RpcClient {
    return {
      ...fakeClient('agent-read-host', []),
      sendRequest: async (method: string) => {
        calls.push(method)
        return { id: '1', ok: true, result: { agents: [] } }
      }
    }
  }

  it('reads once the listing names an agent this build lacks, and never for builtin-only listings', async () => {
    const { act, create } = await import('react-test-renderer')
    const calls: string[] = []
    const client = probeClient(calls)
    const Probe = (props: { rows: { automation: { agentId: string } }[] }) => {
      useAutomationsAgentNames(client, props.rows)
      return null
    }
    let tree: ReturnType<typeof create> | undefined
    await act(async () => {
      tree = create(React.createElement(Probe, { rows: [row('claude'), row('codex')] }))
    })
    expect(calls).not.toContain(AGENT_SESSION_AGENTS_METHOD)
    await act(async () => {
      tree?.update(
        React.createElement(Probe, { rows: [row('claude'), row('custom-acp-reviewer')] })
      )
    })
    expect(calls.filter((method) => method === AGENT_SESSION_AGENTS_METHOD)).toHaveLength(1)
    await act(async () => {
      tree?.update(React.createElement(Probe, { rows: [] }))
    })
    expect(calls.filter((method) => method === AGENT_SESSION_AGENTS_METHOD)).toHaveLength(1)
    await act(async () => {
      tree?.unmount()
    })
  })
})
