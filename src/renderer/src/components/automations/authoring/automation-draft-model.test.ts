import { describe, expect, it } from 'vitest'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import type { AutomationDraft } from './AutomationEditorDialog'
import { botTargetPatch } from './automation-bot-save'
import { buildDraftPrecheck, changedSavedPrompt, draftEdits } from './automation-draft-model'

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

it('offers a prompt saved meanwhile only when saving the draft would replace it', () => {
  const typed = { ...draftAtOpen, prompt: 'Run checks, then lint' }
  const savedMeanwhile = { prompt: 'Run all checks' }

  expect(changedSavedPrompt(typed, draftAtOpen, savedMeanwhile)).toBe('Run all checks')
  expect(changedSavedPrompt(draftAtOpen, draftAtOpen, savedMeanwhile)).toBeNull()
  expect(changedSavedPrompt(typed, draftAtOpen, { prompt: 'Run checks' })).toBeNull()
  expect(changedSavedPrompt(typed, draftAtOpen, { prompt: typed.prompt })).toBeNull()
})

describe('draftEdits', () => {
  it('ignores schedule fields the current preset does not use', () => {
    const retainedCustom = {
      ...draftAtOpen,
      name: 'Updated checks',
      customSchedule: '0 9 * * 1-5'
    }
    const result = draftEdits(retainedCustom, draftAtOpen)

    expect(result.edited('name')).toBe(true)
    expect(result.scheduleEdited).toBe(false)
    expect(draftEdits({ ...draftAtOpen, dayOfWeek: '5' }, draftAtOpen).scheduleEdited).toBe(false)
  })

  it('counts confirming the preset shown for an unsupported saved schedule', () => {
    const unsupported: AutomationDraft = { ...draftAtOpen, scheduleWarning: 'Unsupported' }
    const confirmed: AutomationDraft = {
      ...unsupported,
      customSchedule: '0 9 * * 1-5',
      scheduleWarning: null
    }
    expect(draftEdits(confirmed, unsupported).scheduleEdited).toBe(true)
  })

  it('ignores the time parts a custom or hourly schedule does not use', () => {
    const custom: AutomationDraft = {
      ...draftAtOpen,
      preset: 'custom',
      customSchedule: '0 9 * * *'
    }
    expect(draftEdits({ ...custom, time: '11:00' }, custom).scheduleEdited).toBe(false)
    expect(draftEdits(custom, draftAtOpen).scheduleEdited).toBe(true)

    const hourly: AutomationDraft = { ...draftAtOpen, preset: 'hourly', time: '09:15' }
    expect(draftEdits({ ...hourly, time: '14:15' }, hourly).scheduleEdited).toBe(false)
    expect(draftEdits({ ...hourly, time: '09:45' }, hourly).scheduleEdited).toBe(true)
  })
})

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

  it('saves the local target after a concurrent switch to another bot', () => {
    const local = { ...opened, resultsTo: { channel: 'C0123ABCD' } }
    expect(botTargetPatch(opened, local, { ...opened, botId: 'other' })).toEqual({ bot: local })
  })

  it('saves the local target when results move to a thread and the chat switched concurrently', () => {
    const original: AutomationBotTarget = { ...opened, runsIn: 'chat', chat: { sessionId: 'a' } }
    const current = { ...original, chat: { sessionId: 'b' } }
    const local: AutomationBotTarget = { ...original, resultsTo: 'thread' }
    expect(botTargetPatch(original, local, current)).toEqual({ bot: local })
  })

  it('clears the agent override without reverting a concurrent reaction change', () => {
    expect(botTargetPatch(agent, opened, { ...agent, letBotReact: true })).toStrictEqual({
      bot: { botId: 'bot', runsIn: 'new', resultsTo: 'chat', letBotReact: true }
    })
  })

  it('saves the local agent over a different agent selected concurrently', () => {
    expect(botTargetPatch(opened, agent, { ...opened, agentSetup: { agent: 'claude' } })).toEqual({
      bot: agent
    })
  })

  it('saves the local agent override over a concurrent switch to a saved chat', () => {
    expect(
      botTargetPatch(opened, agent, { ...opened, runsIn: 'chat', chat: { sessionId: 's' } })
    ).toEqual({ bot: agent })
  })
})
