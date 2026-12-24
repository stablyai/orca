import { expect, it } from 'vitest'
import { resolveQuickWorkspaceAgentSelection } from './quick-workspace-agent-selection'

it('keeps the preferred agent when the user has not picked one', () => {
  expect(
    resolveQuickWorkspaceAgentSelection({
      quickAgentOverride: undefined,
      preferredQuickAgent: 'claude',
      disabledTuiAgents: []
    })
  ).toEqual({ quickAgent: 'claude', quickAgentOverride: undefined })
})

it('keeps an explicit Blank Terminal pick', () => {
  expect(
    resolveQuickWorkspaceAgentSelection({
      quickAgentOverride: null,
      preferredQuickAgent: 'claude',
      disabledTuiAgents: []
    })
  ).toEqual({ quickAgent: null, quickAgentOverride: null })
})

it('keeps an explicit pick whose agent the host inventory has not settled on yet', () => {
  expect(
    resolveQuickWorkspaceAgentSelection({
      quickAgentOverride: 'codex',
      preferredQuickAgent: 'claude',
      disabledTuiAgents: []
    })
  ).toEqual({ quickAgent: 'codex', quickAgentOverride: 'codex' })
})

it('replaces an explicit pick the user has disabled with the preferred agent', () => {
  expect(
    resolveQuickWorkspaceAgentSelection({
      quickAgentOverride: 'codex',
      preferredQuickAgent: 'claude',
      disabledTuiAgents: ['codex']
    })
  ).toEqual({ quickAgent: 'claude', quickAgentOverride: 'claude' })
})
