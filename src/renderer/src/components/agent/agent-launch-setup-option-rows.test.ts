import { expect, it } from 'vitest'
import {
  agentLaunchSetupCatalogState,
  agentLaunchSetupModelRows
} from './agent-launch-setup-option-rows'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

const REFUSED: AgentPickerEntry = {
  agent: 'codex',
  label: 'Codex',
  rows: [],
  surfaces: ['chat', 'terminal'],
  defaultSurface: 'chat',
  terminal: { options: {} },
  structured: { options: {} },
  catalog: { origin: 'unknown', unavailable: { reason: 'agentCommandNotRunnable' } },
  catalogRead: 'settled'
}

it('only a chat is told its Command is not a runnable program, with no Retry', () => {
  const chat = agentLaunchSetupCatalogState(REFUSED, [], undefined, 'chat')
  expect(chat.catalogMessage).toMatch(/^Codex's Command in Settings → Agents must start/)
  expect(chat.catalogRetryable).toBe(false)
  const terminal = agentLaunchSetupCatalogState(REFUSED, [], undefined, 'terminal')
  expect(terminal.catalogMessage).toBe('Codex models have not loaded.')
  expect(terminal.catalogRetryable).toBe(true)
})

it('names a current model the agent no longer lists like its listed rows', () => {
  for (const agent of ['claude', 'claude-agent-teams']) {
    const { rows } = agentLaunchSetupModelRows(agent, [], 'claude-opus-5-5', '', false, false)
    expect(rows).toEqual([{ id: 'claude-opus-5-5', label: 'Opus 5.5', unlisted: true }])
  }
})

it('keeps custom and routed saved ids literal', () => {
  for (const id of ['gateway-a/deepseek-flash', 'private-deploy-01', 'gateway-a/claude-opus-5-5']) {
    const { rows } = agentLaunchSetupModelRows('claude', [], id, '', false, false)
    expect(rows).toEqual([{ id, label: id, unlisted: true }])
  }
})
