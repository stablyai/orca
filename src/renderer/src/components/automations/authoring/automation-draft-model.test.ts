import { describe, expect, it } from 'vitest'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import type { AutomationDraft } from './AutomationEditorDialog'
import { botTargetPatch } from './automation-bot-save'
import { buildDraftPrecheck } from './automation-draft-model'

const draftAtOpen: AutomationDraft = {
  name: 'Nightly checks',
  prompt: 'Run checks',
  agentId: 'claude',
  extraAgentArgs: '',
  bot: null,
  projectId: 'repo-1',
  workspaceMode: 'existing',
  workspaceId: '',
  baseBranch: 'main',
  precheckCommand: 'npm test',
  precheckTimeoutSeconds: '60',
  preset: 'weekdays',
  time: '09:00',
  dayOfWeek: '1',
  customSchedule: '',
  savedSchedule: null,
  missedRunGraceMinutes: '720',
  scheduleWarning: null
}

describe('buildDraftPrecheck', () => {
  it('preserves a concurrently updated precheck command when only the timeout changed', () => {
    const draft: AutomationDraft = { ...draftAtOpen, precheckTimeoutSeconds: '120' }
    const current = { precheck: { command: 'npm run lint', timeoutSeconds: 60 } }

    expect(buildDraftPrecheck(draft, draftAtOpen, current)).toEqual({
      command: 'npm run lint',
      timeoutSeconds: 120
    })
  })
})

describe('botTargetPatch', () => {
  const opened: AutomationBotTarget = { botId: 'bot', runsIn: 'new', resultsTo: 'chat' }
  const agent: AutomationBotTarget = { ...opened, agentSetup: { agent: 'codex' } }

  it('keeps a concurrent results change when selecting an agent', () => {
    expect(botTargetPatch(opened, agent, { ...opened, resultsTo: 'none' })).toEqual({
      bot: { botId: 'bot', runsIn: 'new', resultsTo: 'none', agentSetup: { agent: 'codex' } }
    })
  })

  it('keeps a concurrent agent change when redirecting results', () => {
    expect(botTargetPatch(opened, { ...opened, resultsTo: 'none' }, agent)).toEqual({
      bot: { botId: 'bot', runsIn: 'new', resultsTo: 'none', agentSetup: { agent: 'codex' } }
    })
  })

  it('refuses to redirect results after a concurrent switch to another bot', () => {
    const local = { ...opened, resultsTo: { channel: 'C0123ABCD' } }
    expect(botTargetPatch(opened, local, { ...opened, botId: 'other' })).toBeNull()
  })

  it('refuses to send results to a thread after a concurrent switch to another chat', () => {
    const original: AutomationBotTarget = { ...opened, runsIn: 'chat', chat: { sessionId: 'a' } }
    const current = { ...original, chat: { sessionId: 'b' } }
    expect(botTargetPatch(original, { ...original, resultsTo: 'thread' }, current)).toBeNull()
  })

  it('clears the agent override without reverting a concurrent reaction change', () => {
    expect(botTargetPatch(agent, opened, { ...agent, letBotReact: true })).toStrictEqual({
      bot: { botId: 'bot', runsIn: 'new', resultsTo: 'chat', letBotReact: true }
    })
  })

  it('refuses to overwrite a different agent selected concurrently', () => {
    expect(botTargetPatch(opened, agent, { ...opened, agentSetup: { agent: 'claude' } })).toBeNull()
  })

  it('refuses to apply an agent override to a concurrent switch to a saved chat', () => {
    expect(
      botTargetPatch(opened, agent, { ...opened, runsIn: 'chat', chat: { sessionId: 's' } })
    ).toBeNull()
  })
})
