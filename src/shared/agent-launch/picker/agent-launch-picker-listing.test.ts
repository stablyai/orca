import { expect, it } from 'vitest'
import {
  agentInstallOfferCandidates,
  isAgentMenuZeroReady,
  listAgentPickerEntries
} from './agent-launch-picker-listing'
import type { AgentPickerEntry } from './agent-launch-picker'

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
  expect(listed(entries, ' ', 'cline')).toEqual(['Claude', 'Codex', 'Cline'])
  expect(listed(entries, ' ', 'grok')).toEqual(['Claude', 'Codex'])
  expect(listed(notInstalled, '')).toEqual(['Cline', 'Grok'])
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
      detection: { detectedIds: null, detectionFailed: false, needsServerUpdate: true }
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
