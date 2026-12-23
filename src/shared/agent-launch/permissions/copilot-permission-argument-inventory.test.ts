import { describe, expect, it } from 'vitest'
import { uniqueSourceArgValue } from '../choices/agent-choice-args'
import type { AgentPickerDraft, AgentPickerEntry } from '../picker/agent-launch-picker'
import {
  agentPickerArgumentPermission,
  editAgentPickerPermission
} from '../picker/agent-launch-picker-permission'
import { analyzeAgentChoiceWords } from './agent-permission-args'
import { agentPermissionArgs, agentPermissionChoices } from './tui-agent-permission-choice'
import { liftAgentPermissionArgs } from './tui-agent-permission-lift'

function copilotDraft(args: string): { entry: AgentPickerEntry; draft: AgentPickerDraft } {
  const entry: AgentPickerEntry = {
    agent: 'copilot',
    label: 'Copilot',
    rows: [],
    surfaces: ['terminal'],
    defaultSurface: 'terminal',
    terminal: {},
    structured: {},
    catalog: { origin: 'unknown' },
    arguments: args
  }
  return {
    entry,
    draft: { agent: 'copilot', surface: 'terminal', choices: {}, arguments: args }
  }
}

describe('Copilot permission argument inventory', () => {
  it.each([
    ['--sandbox --allow-all', '--yolo --sandbox'],
    ['--no-auto-update --no-ask-user --allow-all', '--yolo --no-auto-update --no-ask-user'],
    ['--disable-builtin-mcps --allow-all', '--yolo --disable-builtin-mcps'],
    ['--log-level warning --allow-all', '--yolo --log-level warning'],
    ['--plugin-dir ~/plugins --allow-all', '--yolo --plugin-dir ~/plugins'],
    ['--auto-tier balanced --allow-all', '--yolo --auto-tier balanced'],
    ['--available-tools view grep --allow-all', '--yolo --available-tools view grep'],
    ['--excluded-tools web_fetch --allow-all', '--yolo --excluded-tools web_fetch']
  ])('replaces a trailing permission flag in %s', (args, expected) => {
    const { entry, draft } = copilotDraft(args)
    expect(analyzeAgentChoiceWords('copilot', args.split(' ')).roles).not.toContain('uncertain')
    expect(agentPickerArgumentPermission(entry, draft)?.opaque).toBe(false)
    const once = editAgentPickerPermission(entry, draft, 'full-access')
    expect(once.arguments).toBe(expected)
    expect(editAgentPickerPermission(entry, once, 'full-access').arguments).toBe(expected)
  })

  it.each(['--resume --yolo', '--unknown-flag --yolo'])(
    'leaves optional-value or unknown flag %s opaque',
    (args) => {
      const { entry, draft } = copilotDraft(args)
      expect(agentPickerArgumentPermission(entry, draft)?.opaque).toBe(true)
      expect(editAgentPickerPermission(entry, draft, 'own').arguments).toBe(args)
    }
  )

  it('lifts every Orca-written Copilot permission recipe after known options', () => {
    for (const choice of agentPermissionChoices('copilot')) {
      const recipe = agentPermissionArgs('copilot', choice)
      if (recipe) {
        expect(
          liftAgentPermissionArgs(
            'copilot',
            `--sandbox --log-level warning --available-tools view grep ${recipe}`
          )
        ).toEqual({
          choice,
          args: '--sandbox --log-level warning --available-tools view grep'
        })
      }
    }
  })

  it('recognizes model and effort options after known Copilot flags', () => {
    expect(uniqueSourceArgValue('copilot', '--sandbox --model claude-sonnet-4', 'model')).toBe(
      'claude-sonnet-4'
    )
    expect(
      uniqueSourceArgValue('copilot', '--no-auto-update --reasoning-effort high', 'effort')
    ).toBe('high')
  })
})
