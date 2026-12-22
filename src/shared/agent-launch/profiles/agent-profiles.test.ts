import { describe, expect, it } from 'vitest'
import { resolveAgentLaunchCommand } from '../startup/tui-agent-launch-command'
import { tokenizeStartupCommand } from '../startup/tui-agent-startup-shell'
import {
  agentPickerFreshLaunchInputs,
  type AgentPickerDraft,
  type AgentPickerEntry
} from '../picker/agent-launch-picker'
import { agentPickerPanelArguments } from '../picker/agent-launch-picker-arguments'
import { applyAgentPickerEdit } from '../picker/agent-launch-picker-edits'
import { toAgentLaunchPreferences } from '../choices/agent-launch-preferences'
import { isAgentProfileName } from './agent-profiles'
import type { TuiAgent } from '../catalog/tui-agent'

function tokens(command: string): string[] {
  const parsed = tokenizeStartupCommand(command, 'posix')
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  return parsed.tokens
}

function launch(agent: TuiAgent, profile: string, agentArgs = '') {
  return resolveAgentLaunchCommand({
    agent,
    cmdOverrides: {},
    platform: 'linux',
    shell: 'posix',
    agentArgs,
    sessionOptions: { profile },
    sessionOptionsOverrideAgentArgs: true
  })
}

describe('agent profile launch choices', () => {
  it.each(['hermes', 'omp'] as const)(
    'launches %s with the selected profile before user arguments',
    (agent) => {
      const result = launch(agent, 'work', '--search')
      expect(result.ok).toBe(true)
      if (!result.ok) {
        return
      }
      const argv = tokens(result.command)
      expect(argv[argv.indexOf('--profile') + 1]).toBe('work')
      expect(argv).toContain('--search')
      expect(argv.indexOf('--profile')).toBeLessThan(
        argv.includes('--') ? argv.indexOf('--') : argv.length
      )
    }
  )

  it('omits the profile flag for the default choice and rejects invalid names', () => {
    const none = resolveAgentLaunchCommand({
      agent: 'omp',
      cmdOverrides: {},
      platform: 'linux',
      shell: 'posix',
      agentArgs: '',
      sessionOptions: {},
      sessionOptionsOverrideAgentArgs: true
    })
    expect(none.ok && tokens(none.command)).not.toContain('--profile')
    const invalid = launch('omp', '../escape')
    expect(invalid.ok && tokens(invalid.command)).not.toContain('--profile')
    expect(isAgentProfileName('codex', '../escape')).toBe(false)
  })

  it('replaces an explicit profile in saved arguments', () => {
    const result = launch('omp', 'work', '--profile old --search')
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    const argv = tokens(result.command)
    expect(argv.filter((token) => token === '--profile')).toHaveLength(1)
    expect(argv).not.toContain('old')
    expect(argv).toContain('--search')
  })

  it('picking a profile applies it to the next terminal launch', () => {
    const entry = {
      agent: 'hermes',
      label: 'Hermes',
      rows: [],
      surfaces: ['terminal'],
      defaultSurface: 'terminal',
      terminal: {},
      structured: {},
      catalog: { origin: 'unknown' },
      draftTarget: { key: 'local', executionHostId: 'local' }
    } satisfies AgentPickerEntry
    const draft: AgentPickerDraft = {
      agent: 'hermes',
      surface: 'terminal',
      choices: {}
    }
    const picked = applyAgentPickerEdit(entry, draft, {
      kind: 'choice',
      patch: { options: { profile: 'work' } }
    })
    expect(picked.surface).toBe('terminal')
    expect(
      agentPickerFreshLaunchInputs(picked, { surface: 'terminal', executionHostId: 'local' }, entry)
        .sessionOptions
    ).toEqual({ profile: 'work' })
    const cleared = applyAgentPickerEdit(entry, picked, {
      kind: 'choice',
      patch: { options: { profile: null } }
    })
    expect(
      agentPickerFreshLaunchInputs(
        cleared,
        { surface: 'terminal', executionHostId: 'local' },
        entry
      ).sessionOptions
    ).toBeUndefined()
    expect(agentPickerPanelArguments(entry, picked).choices.options?.profile).toBe('work')
  })
  it('carries the profile through launch preferences', () => {
    expect(toAgentLaunchPreferences({ profile: 'work' }, 'codex')).toEqual({ profile: 'work' })
    expect(toAgentLaunchPreferences({ profile: 'work' }, 'omp')).toEqual({ profile: 'work' })
    expect(toAgentLaunchPreferences({ profile: 'work' }, 'claude')).toBeUndefined()
  })
  it('carries a Codex profile into terminal and chat launches', () => {
    const entry = {
      agent: 'codex',
      label: 'Codex',
      rows: [],
      surfaces: ['chat', 'terminal'],
      defaultSurface: 'chat',
      terminal: {},
      structured: {},
      catalog: { origin: 'unknown' },
      draftTarget: { key: 'local', executionHostId: 'local' }
    } satisfies AgentPickerEntry
    const picked = applyAgentPickerEdit(
      entry,
      { agent: 'codex', surface: 'chat', choices: {} },
      { kind: 'choice', patch: { options: { profile: 'work' } } }
    )
    expect(picked.surface).toBe('chat')
    expect(
      agentPickerFreshLaunchInputs(picked, { surface: 'chat', executionHostId: 'local' }, entry)
        .sessionOptions
    ).toEqual({ profile: 'work' })
  })
  it.each(['hermes', 'codex', 'omp'] as const)(
    'keeps the %s profile when the model changes',
    (agent) => {
      const entry = {
        agent,
        label: agent,
        rows: [],
        surfaces: ['terminal'],
        defaultSurface: 'terminal',
        terminal: {},
        structured: {},
        catalog: { origin: 'unknown' },
        draftTarget: { key: 'local', executionHostId: 'local' }
      } satisfies AgentPickerEntry
      const edits = [{ model: 'a/one' }, { options: { profile: 'work' } }, { model: 'a/two' }]
      const draft = edits.reduce<AgentPickerDraft>(
        (current, patch) => applyAgentPickerEdit(entry, current, { kind: 'choice', patch }),
        { agent, surface: 'terminal', choices: {} }
      )
      expect(draft.choices.options?.profile).toBe('work')
      expect(draft.acceptedEdits?.choices.options?.profile).not.toBeNull()
    }
  )
})
