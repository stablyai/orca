import { describe, expect, it } from 'vitest'
import { agentPickerEntriesFromRows, filterUsableAgentPickerEntries } from './agent-launch-picker'
import { buildNewTabAgentMenuRows } from './agent-launch-picker-rows'
import type { TuiAgent } from '../catalog/tui-agent'

const emptySeed = () => ({ terminal: {}, structured: {}, arguments: undefined })
const labelFor = (agent: TuiAgent) => agent.toUpperCase()
const buildEntries = (
  rows: ReturnType<typeof buildNewTabAgentMenuRows>,
  detected: readonly TuiAgent[],
  defaultAgent: TuiAgent | null = null
) => agentPickerEntriesFromRows(rows, detected, emptySeed, labelFor, defaultAgent)

describe('filterUsableAgentPickerEntries', () => {
  it('excludes disabled, setup-only, and chat-unavailable harnesses while keeping ready chat and CLI harnesses', () => {
    const detected: TuiAgent[] = ['claude', 'codex', 'aider']
    const disabled: TuiAgent[] = ['codex']
    const rows = buildNewTabAgentMenuRows({
      settings: {
        agentDefaultSurface: 'chat',
        defaultTuiAgent: 'claude',
        disabledTuiAgents: disabled
      },
      detectedOnHost: detected,
      chatAgents: ['claude', 'codex', 'antigravity', 'opencode', 'grok', 'cursor'],
      hostChatAnswer: (agent) => (agent === 'cursor' ? 'not-on-host' : 'yes'),
      chatProgram: (agent) =>
        agent === 'claude' || agent === 'antigravity'
          ? 'available'
          : agent === 'opencode'
            ? 'installable'
            : 'missing'
    })
    const usable = filterUsableAgentPickerEntries(buildEntries(rows, detected, 'claude'), {
      disabled,
      label: labelFor
    })
    expect(usable.map((e) => [e.agent, e.surfaces])).toEqual([
      ['claude', ['chat', 'terminal']],
      ['antigravity', ['chat']],
      ['aider', ['terminal']]
    ])
    const prebuilt = buildEntries(
      [
        { kind: 'chat', agent: 'claude' },
        { kind: 'cli', agent: 'codex' }
      ],
      ['claude', 'codex'],
      'claude'
    )
    expect(
      filterUsableAgentPickerEntries(prebuilt, { disabled, label: labelFor }).map((e) => e.agent)
    ).toEqual(['claude'])
  })

  it('keeps installed CLIs on chat-restricted hosts (Windows, SSH, WSL, subfolder) while excluding uninstalled ones', () => {
    for (const reason of ['windows', 'ssh', 'wsl', 'subfolder'] as const) {
      const detected: TuiAgent[] = ['claude']
      const rows = buildNewTabAgentMenuRows({
        settings: { agentDefaultSurface: 'chat' },
        detectedOnHost: detected,
        chatAgents: ['claude', 'codex', 'opencode'],
        hostChatAnswer: () => reason,
        chatProgram: (agent) => (agent === 'claude' ? 'available' : 'missing')
      })
      const entries = filterUsableAgentPickerEntries(buildEntries(rows, detected), {
        label: labelFor
      })
      expect(entries.map((e) => e.agent)).toEqual(['claude'])
      expect(entries[0]?.surfaces).toEqual(['terminal'])
      expect(
        entries[0]?.rows.some((r) => r.kind === 'chat-unavailable' && r.reason === reason)
      ).toBe(true)
    }
  })

  it('pins a recovery entry only while an ineligible selected agent remains selected and returns empty with 0 usable agents', () => {
    const detected: TuiAgent[] = ['claude', 'codex']
    const rows = buildNewTabAgentMenuRows({
      settings: { agentDefaultSurface: 'chat', disabledTuiAgents: ['codex'] },
      detectedOnHost: detected,
      chatAgents: ['claude', 'codex', 'opencode'],
      hostChatAnswer: () => 'yes',
      chatProgram: (agent) => (agent === 'claude' ? 'available' : 'missing')
    })
    const raw = buildEntries(rows, detected, 'claude')
    const disabledRecovery = filterUsableAgentPickerEntries(raw, {
      disabled: ['codex'],
      selectedAgent: 'codex',
      label: labelFor,
      executionHostId: 'local'
    })
    expect(disabledRecovery.map((e) => e.agent)).toEqual(['codex', 'claude'])
    expect(disabledRecovery[0]).toMatchObject({
      surfaces: [],
      catalogRead: 'unsupported',
      recoveryReason: 'disabled'
    })
    const missingRecovery = filterUsableAgentPickerEntries(raw, {
      disabled: ['codex'],
      selectedAgent: 'opencode',
      label: labelFor,
      executionHostId: 'runtime:env-1'
    })
    expect(missingRecovery.map((e) => e.agent)).toEqual(['opencode', 'claude'])
    expect(missingRecovery[0]).toMatchObject({
      surfaces: [],
      catalogRead: 'unsupported',
      recoveryReason: 'unavailable'
    })
    expect(missingRecovery[0]?.rows[0]?.executionHostId).toBe('runtime:env-1')
    const afterSwitch = filterUsableAgentPickerEntries(raw, {
      disabled: ['codex'],
      selectedAgent: 'claude',
      label: labelFor
    })
    expect(afterSwitch.map((e) => e.agent)).toEqual(['claude'])
    const emptyRows = buildNewTabAgentMenuRows({
      settings: { agentDefaultSurface: 'chat', disabledTuiAgents: ['claude'] },
      detectedOnHost: ['claude'],
      chatAgents: ['claude', 'opencode'],
      hostChatAnswer: () => 'yes',
      chatProgram: () => 'missing'
    })
    expect(
      filterUsableAgentPickerEntries(buildEntries(emptyRows, ['claude']), {
        disabled: ['claude'],
        selectedAgent: null,
        label: labelFor
      })
    ).toEqual([])
  })

  it('preserves check-failed recovery reason without reporting missing installation, while disabled still wins', () => {
    const checkFailedRows = [
      { kind: 'chat' as const, agent: 'claude' as const },
      {
        kind: 'chat-unavailable' as const,
        agent: 'codex' as const,
        reason: 'check-failed' as const
      }
    ]
    const raw = buildEntries(checkFailedRows, ['claude'], 'claude')
    const usableOnly = filterUsableAgentPickerEntries(raw, { label: labelFor })
    const recovered = filterUsableAgentPickerEntries(usableOnly, {
      selectedAgent: 'codex',
      selectedRows: checkFailedRows.filter((row) => row.agent === 'codex'),
      label: labelFor
    })
    expect(recovered[0]).toMatchObject({
      agent: 'codex',
      surfaces: [],
      catalogRead: 'unsupported',
      recoveryReason: 'check-failed',
      rows: [{ kind: 'chat-unavailable', agent: 'codex', reason: 'check-failed' }]
    })
    const disabledWins = filterUsableAgentPickerEntries(usableOnly, {
      disabled: ['codex'],
      selectedAgent: 'codex',
      selectedRows: checkFailedRows.filter((row) => row.agent === 'codex'),
      label: labelFor
    })
    expect(disabledWins[0]?.recoveryReason).toBe('disabled')
  })

  it('keeps the + tab menu rows unchanged (retaining setup and chat-unavailable rows)', () => {
    const rows = buildNewTabAgentMenuRows({
      settings: { agentDefaultSurface: 'chat', defaultTuiAgent: 'claude' },
      detectedOnHost: ['claude'],
      chatAgents: ['claude', 'opencode', 'cursor'],
      hostChatAnswer: (agent) => (agent === 'cursor' ? 'not-on-host' : 'yes'),
      chatProgram: (agent) =>
        agent === 'claude' ? 'available' : agent === 'opencode' ? 'installable' : 'missing',
      offerAgentSetup: true,
      hostPlatform: 'darwin'
    })
    expect(rows).toEqual([
      { kind: 'chat', agent: 'claude' },
      { kind: 'chat', agent: 'opencode', setup: true },
      { kind: 'chat-unavailable', agent: 'cursor', reason: 'not-on-host' }
    ])
    expect(buildEntries(rows, ['claude'], 'claude').map((e) => e.agent)).toEqual([
      'claude',
      'opencode',
      'cursor'
    ])
  })
})
