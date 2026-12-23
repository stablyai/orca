import { expect, it } from 'vitest'
import type { TuiAgent } from '../catalog/tui-agent'
import {
  agentInstallOfferCandidates,
  agentPickerOpeningAgent,
  isAgentMenuZeroReady,
  listAgentMenuRows,
  listAgentPickerEntries,
  listedAgentIds
} from './agent-launch-picker-listing'
import { agentPickerEntriesFromRows, type AgentPickerEntry } from './agent-launch-picker'
import {
  agentMenuRowReady,
  buildNewTabAgentMenuRows,
  type NewTabAgentMenuRow
} from './agent-launch-picker-rows'

it('lists only agents the host can launch until a search names another', () => {
  const entry = (label: string, row: AgentPickerEntry['rows'][number]): AgentPickerEntry => ({
    agent: row.agent,
    label,
    rows: [row],
    surfaces: row.kind === 'chat-unavailable' ? [] : ['chat'],
    defaultSurface: 'chat',
    terminal: {},
    structured: {},
    catalog: { origin: 'unknown' }
  })
  const notInstalled = [
    entry('Cline', { kind: 'chat', agent: 'cline', setup: true }),
    entry('Grok', { kind: 'chat-unavailable', agent: 'grok', reason: 'not-installed' })
  ]
  const entries = [
    entry('Claude', { kind: 'chat', agent: 'claude' }),
    entry('Codex', { kind: 'cli', agent: 'codex' }),
    ...notInstalled
  ]
  const listed = (...args: Parameters<typeof listAgentPickerEntries>) =>
    listAgentPickerEntries(...args).map((row) => row.label)
  expect(listed(entries, '')).toEqual(['Claude', 'Codex'])
  expect(listed(entries, 'cli')).toEqual(['Cline'])
  // `kept` stays only when it has a launchable surface; an unlaunchable default is dropped.
  expect(listed(entries, ' ', ['cline'])).toEqual(['Claude', 'Codex', 'Cline'])
  expect(listed(entries, ' ', ['grok'])).toEqual(['Claude', 'Codex'])
  expect(listed(notInstalled, '')).toEqual(['Cline', 'Grok'])
  // Every kept agent stays, as the pane shown and the agent running.
  expect(listed(entries, '', ['claude', 'cline'])).toEqual(['Claude', 'Codex', 'Cline'])

  // A ready form agent opens first; an unready one yields to `kept`, then to the first ready agent.
  expect(agentPickerOpeningAgent(entries, 'codex', 'cline')).toBe('codex')
  expect(agentPickerOpeningAgent(entries, 'grok', 'cline')).toBe('cline')
  expect(agentPickerOpeningAgent(entries, 'grok')).toBe('claude')
  expect(agentPickerOpeningAgent(notInstalled, 'grok')).toBe('grok')
  expect(agentPickerOpeningAgent([], 'grok')).toBe('grok')
})

it('detects 0-ready settled menus and filters disabled install offer candidates', () => {
  expect(isAgentMenuZeroReady(undefined)).toBe(false)
  expect(isAgentMenuZeroReady({ state: 'loading' })).toBe(false)
  expect(isAgentMenuZeroReady({ state: 'settled', rows: [] })).toBe(true)
  expect(
    isAgentMenuZeroReady({
      state: 'settled',
      rows: [
        { kind: 'chat', agent: 'claude', setup: true },
        { kind: 'chat-unavailable', agent: 'codex', reason: 'not-installed' }
      ]
    })
  ).toBe(true)
  expect(
    isAgentMenuZeroReady({
      state: 'settled',
      rows: [],
      detection: { detectedIds: null, detectionFailed: true, needsServerUpdate: false }
    })
  ).toBe(false)
  expect(
    isAgentMenuZeroReady({
      state: 'settled',
      rows: [],
      detection: { detectedIds: [], detectionFailed: false, needsServerUpdate: true }
    })
  ).toBe(false)
  expect(
    isAgentMenuZeroReady({
      state: 'settled',
      rows: [{ kind: 'cli', agent: 'codex' }]
    })
  ).toBe(false)
  expect(agentInstallOfferCandidates(undefined)).toEqual(['claude', 'codex'])
  expect(agentInstallOfferCandidates(['claude'])).toEqual(['codex'])
  expect(agentInstallOfferCandidates(['claude', 'codex'])).toEqual([])
})

it('omits setup-only chats unsearched and agrees agent-for-agent with listAgentPickerEntries', () => {
  const installed: TuiAgent[] = ['claude', 'codex']
  const roster: TuiAgent[] = [
    'claude',
    'codex',
    'copilot',
    'goose',
    'kiro',
    'cline',
    'qoder',
    'kilo'
  ]
  const rows = buildNewTabAgentMenuRows({
    settings: { agentDefaultSurface: 'chat', disabledTuiAgents: [] },
    detectedOnHost: installed,
    chatAgents: roster,
    chatProgram: (agent) => (installed.includes(agent) ? 'available' : 'installable'),
    hostChatAnswer: () => 'yes',
    offerAgentSetup: true,
    hostPlatform: 'linux'
  })
  const entries = agentPickerEntriesFromRows(
    rows,
    installed,
    () => ({ terminal: {}, structured: {} }),
    (agent) => agent,
    undefined
  )

  const listedRows = listAgentMenuRows(rows)
  const listedEntries = listAgentPickerEntries(entries, '')

  expect(listedRows.some((row) => row.kind === 'chat' && row.setup)).toBe(false)
  expect([...new Set(listedRows.map((row) => row.agent))]).toEqual(['claude', 'codex'])
  expect([...new Set(listedRows.map((row) => row.agent))]).toEqual(
    listedEntries.map((entry) => entry.agent)
  )

  // A typed query keeps setup rows; a host with nothing ready keeps all rows.
  expect(
    listAgentMenuRows(rows, 'cop').some(
      (row) => row.agent === 'copilot' && row.kind === 'chat' && row.setup
    )
  ).toBe(true)
  const setupOnly: NewTabAgentMenuRow[] = [
    { kind: 'chat', agent: 'cline', setup: true },
    { kind: 'chat-unavailable', agent: 'grok', reason: 'not-installed' }
  ]
  expect(listAgentMenuRows(setupOnly)).toEqual(setupOnly)

  // `kept` retains a launchable agent (setup chat) but drops an unlaunchable chat-unavailable one.
  const mixed: NewTabAgentMenuRow[] = [
    { kind: 'chat', agent: 'claude' },
    { kind: 'chat', agent: 'cline', setup: true },
    { kind: 'chat-unavailable', agent: 'grok', reason: 'not-installed' }
  ]
  expect(listAgentMenuRows(mixed, '', 'cline').map((row) => row.agent)).toEqual(['claude', 'cline'])
  expect(listAgentMenuRows(mixed, '', 'grok').map((row) => row.agent)).toEqual(['claude'])
})

it('listedAgentIds returns enabled detected agents, is null-safe, keeps kept, and agrees with menu/picker listing', () => {
  const detected = ['codex', 'claude', 'goose', 'unknown-agent']
  const disabled: TuiAgent[] = ['goose']

  expect(listedAgentIds({ detected, disabled })).toEqual(['claude', 'codex'])
  expect(listedAgentIds({ detected: null, disabled })).toEqual([])
  expect(listedAgentIds({ detected: undefined, disabled })).toEqual([])
  expect(listedAgentIds({ detected: ['claude'], disabled: ['claude'], kept: 'claude' })).toEqual([
    'claude'
  ])
  expect(listedAgentIds({ detected: null, disabled, kept: 'cline' })).toEqual(['cline'])
  expect(listedAgentIds({ detected: ['claude'], disabled, kept: ['claude', 'goose'] })).toEqual([
    'claude',
    'goose'
  ])

  // Agrees with listAgentMenuRows and listAgentPickerEntries when CLI-installed agents are listed.
  const rows = buildNewTabAgentMenuRows({
    settings: { agentDefaultSurface: 'terminal', disabledTuiAgents: disabled },
    detectedOnHost: ['codex', 'claude', 'goose'],
    chatAgents: ['claude', 'codex', 'copilot', 'goose'],
    chatProgram: (agent) => (agent === 'claude' || agent === 'codex' ? 'available' : 'installable'),
    hostChatAnswer: () => 'yes',
    offerAgentSetup: true,
    hostPlatform: 'linux'
  })
  const entries = agentPickerEntriesFromRows(
    rows,
    ['codex', 'claude', 'goose'],
    () => ({ terminal: {}, structured: {} }),
    (agent) => agent,
    undefined
  )
  const listed = listedAgentIds({ detected, disabled })
  expect(listed).toEqual([...new Set(listAgentMenuRows(rows).map((row) => row.agent))])
  expect(listed).toEqual(listAgentPickerEntries(entries, '').map((entry) => entry.agent))
})

it('lists a chat-only installed DSH for a handoff picker that opts in, and keeps it hidden otherwise', () => {
  // Fake host: `dsh --profile acp` is here, but its `dsh-tui` CLI is not detected,
  // and the user's default surface is terminal, so no chat preference names DSH.
  const rowsFor = (args: {
    includeChatOnlyInstalled?: boolean
    disabledTuiAgents?: TuiAgent[]
    dshProgram?: 'available' | 'installable' | 'missing' | 'unknown'
    dshAnswer?: 'yes' | 'too-old' | 'not-on-host'
  }) =>
    buildNewTabAgentMenuRows({
      settings: {
        agentDefaultSurface: 'terminal',
        disabledTuiAgents: args.disabledTuiAgents ?? []
      },
      detectedOnHost: ['claude', 'pi'],
      chatAgents: ['claude', 'pi', 'dsh'],
      chatProgram: (agent) => (agent === 'dsh' ? (args.dshProgram ?? 'available') : 'available'),
      hostChatAnswer: (agent) => (agent === 'dsh' ? (args.dshAnswer ?? 'yes') : 'yes'),
      hostPlatform: 'darwin',
      ...(args.includeChatOnlyInstalled === undefined
        ? {}
        : { includeChatOnlyInstalled: args.includeChatOnlyInstalled })
    })
  const entriesFor = (rows: NewTabAgentMenuRow[]) =>
    agentPickerEntriesFromRows(
      rows,
      ['claude', 'pi'],
      () => ({ terminal: {}, structured: {} }),
      (agent) => (agent === 'dsh' ? 'DeepSeek Harness' : agent),
      undefined
    )

  const optedIn = rowsFor({ includeChatOnlyInstalled: true })
  const dshRows = optedIn.filter((row) => row.agent === 'dsh')
  expect(dshRows).toEqual([{ kind: 'chat', agent: 'dsh' }])
  expect(dshRows.every(agentMenuRowReady)).toBe(true)
  const entries = entriesFor(optedIn)
  expect(entries.find((entry) => entry.agent === 'dsh')?.surfaces).toEqual(['chat'])
  expect(listAgentPickerEntries(entries, '').map((entry) => entry.label)).toContain(
    'DeepSeek Harness'
  )
  expect(listAgentPickerEntries(entries, 'DeepSeek Harness').map((entry) => entry.agent)).toContain(
    'dsh'
  )

  // Without the opt-in the other pickers keep their current rows.
  expect(rowsFor({}).some((row) => row.agent === 'dsh')).toBe(false)
  expect(rowsFor({ includeChatOnlyInstalled: false }).some((row) => row.agent === 'dsh')).toBe(
    false
  )

  // Disabled, refused and unavailable installs stay hidden even when opted in.
  for (const rows of [
    rowsFor({ includeChatOnlyInstalled: true, disabledTuiAgents: ['dsh'] }),
    rowsFor({ includeChatOnlyInstalled: true, dshAnswer: 'too-old' }),
    rowsFor({ includeChatOnlyInstalled: true, dshAnswer: 'not-on-host' }),
    rowsFor({ includeChatOnlyInstalled: true, dshProgram: 'missing' }),
    rowsFor({ includeChatOnlyInstalled: true, dshProgram: 'installable' }),
    rowsFor({ includeChatOnlyInstalled: true, dshProgram: 'unknown' })
  ]) {
    expect(rows.filter((row) => row.agent === 'dsh' && agentMenuRowReady(row))).toEqual([])
    expect(listAgentPickerEntries(entriesFor(rows), '').map((entry) => entry.agent)).not.toContain(
      'dsh'
    )
  }
})

it('keeps too-old agents visible unsearched without marking them ready', () => {
  const rows: NewTabAgentMenuRow[] = [
    { kind: 'chat', agent: 'claude' },
    { kind: 'chat-unavailable', agent: 'devin', reason: 'too-old' },
    { kind: 'chat-unavailable', agent: 'grok', reason: 'not-installed' }
  ]
  const entries = agentPickerEntriesFromRows(
    rows,
    ['claude'],
    () => ({ terminal: {}, structured: {} }),
    (agent) => agent,
    undefined
  )
  expect(listAgentMenuRows(rows).map((row) => row.agent)).toEqual(['claude', 'devin'])
  expect(listAgentPickerEntries(entries, '').map((entry) => entry.agent)).toEqual([
    'claude',
    'devin'
  ])
  expect(agentPickerOpeningAgent(entries, 'devin')).toBe('claude')
  expect(
    isAgentMenuZeroReady({
      state: 'settled',
      rows: [{ kind: 'chat-unavailable', agent: 'devin', reason: 'too-old' }]
    })
  ).toBe(true)
})
