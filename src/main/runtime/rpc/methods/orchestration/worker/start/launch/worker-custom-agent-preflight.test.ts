import { describe, expect, it } from 'vitest'
import {
  assertWorkerCustomAgentSelectable,
  readCustomTuiAgents,
  resolveWorkerCustomAgent,
  resolveWorkerCustomAgentSelection
} from './worker-custom-agent-preflight'
import type { CustomTuiAgent } from '../../../../../../../../shared/agent-launch/catalog/custom-tui-agents'

const entries: CustomTuiAgent[] = [
  { id: 'wrapper-doubao', name: '形态B wrapper', agent: 'doubao', command: 'node a.mjs' }
]

describe('readCustomTuiAgents', () => {
  it('returns an empty list when nothing is configured', () => {
    expect(readCustomTuiAgents({})).toEqual([])
  })

  it('normalizes entries through the shared normalizer', () => {
    // A line break would run the rest as a separate shell command, so the normalizer collapses
    // it; an entry without a known base agent is dropped entirely.
    const normalized = readCustomTuiAgents({
      customTuiAgents: [
        { id: 'ok', name: 'Ok', agent: 'doubao', command: 'node a.mjs' },
        { id: 'broken', name: 'Broken', agent: 'doubao', command: 'node\nb.mjs' },
        { id: 'unknown-agent', name: 'Unknown', agent: 'not-an-agent', command: 'node c.mjs' }
      ] as CustomTuiAgent[]
    })
    expect(normalized.map((entry) => [entry.id, entry.command])).toEqual([
      ['ok', 'node a.mjs'],
      ['broken', 'node b.mjs']
    ])
  })
})

describe('resolveWorkerCustomAgentSelection', () => {
  it('resolves a saved entry by id and returns its own command', () => {
    const selection = resolveWorkerCustomAgentSelection({
      customTuiAgents: entries,
      selector: 'wrapper-doubao'
    })
    expect(selection).toEqual({
      id: 'wrapper-doubao',
      name: '形态B wrapper',
      agent: 'doubao',
      command: 'node a.mjs'
    })
  })

  it('refuses an unknown selector and names the configured entries', () => {
    expect(() =>
      resolveWorkerCustomAgentSelection({ customTuiAgents: entries, selector: 'nope' })
    ).toThrow(/No custom agent named "nope" is configured.*wrapper-doubao/)
  })

  it('refuses an unknown selector when nothing is configured', () => {
    expect(() =>
      resolveWorkerCustomAgentSelection({ customTuiAgents: [], selector: 'nope' })
    ).toThrow(/Settings → Agents → Custom TUI agents/)
  })

  it('refuses a selector that disagrees with the resolved agent', () => {
    expect(() =>
      resolveWorkerCustomAgentSelection({
        customTuiAgents: entries,
        selector: 'wrapper-doubao',
        resolvedAgent: 'claude'
      })
    ).toThrow(/name different agents/)
  })

  it('accepts a selector that agrees with the resolved agent', () => {
    expect(
      resolveWorkerCustomAgentSelection({
        customTuiAgents: entries,
        selector: 'wrapper-doubao',
        resolvedAgent: 'doubao'
      }).agent
    ).toBe('doubao')
  })

  it('refuses an entry whose base agent is disabled', () => {
    expect(() =>
      resolveWorkerCustomAgentSelection({
        customTuiAgents: entries,
        selector: 'wrapper-doubao',
        disabledTuiAgents: ['doubao']
      })
    ).toThrow(/which is disabled/)
  })
})

describe('assertWorkerCustomAgentSelectable', () => {
  it('refuses a terminal combination', () => {
    expect(() =>
      assertWorkerCustomAgentSelectable({
        customTuiAgents: entries,
        selector: 'wrapper-doubao',
        terminal: 'term_1'
      })
    ).toThrow(/cannot combine with --terminal/)
  })

  it('accepts a usable entry and returns it', () => {
    expect(
      assertWorkerCustomAgentSelectable({ customTuiAgents: entries, selector: 'wrapper-doubao' })
        .command
    ).toBe('node a.mjs')
  })
})

describe('resolveWorkerCustomAgent', () => {
  it('is undefined when the start names no custom agent', () => {
    const runtime = { getClientSettings: () => ({ customTuiAgents: entries }) }
    expect(resolveWorkerCustomAgent(runtime, {})).toBeUndefined()
  })

  it('reads the host settings, so the command comes from the saved entry', () => {
    const runtime = { getClientSettings: () => ({ customTuiAgents: entries }) }
    expect(resolveWorkerCustomAgent(runtime, { customAgent: 'wrapper-doubao' })?.command).toBe(
      'node a.mjs'
    )
  })
})
