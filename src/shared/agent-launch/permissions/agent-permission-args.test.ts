import { describe, expect, it } from 'vitest'
import type { AgentPickerDraft, AgentPickerEntry } from '../picker/agent-launch-picker'
import {
  agentPickerArgumentPermission,
  editAgentPickerPermission
} from '../picker/agent-launch-picker-permission'
import { agentPermissionArgsForLaunch, analyzeAgentChoiceWords } from './agent-permission-args'

const bypass = '--dangerously-bypass-approvals-and-sandbox'

describe('Doubao permission flag conflict', () => {
  it.each([
    '--permission-mode plan',
    '--permission-mode=plan',
    '--model x --permission-mode bypass'
  ])('skips the bypass flag when user args carry %s', (userArgs) => {
    expect(agentPermissionArgsForLaunch('doubao', 'full-access', userArgs)).toBeNull()
  })

  it('still adds the bypass flag when no permission flag is present', () => {
    expect(agentPermissionArgsForLaunch('doubao', 'full-access', '--model x')).toBe(bypass)
  })
})

describe('Doubao --permission-mode operand', () => {
  function doubaoDraft(args: string): { entry: AgentPickerEntry; draft: AgentPickerDraft } {
    const entry: AgentPickerEntry = {
      agent: 'doubao',
      label: 'Doubao',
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
      draft: { agent: 'doubao', surface: 'terminal', choices: {}, arguments: args }
    }
  }

  it('drops the operand when full-access replaces a space-separated --permission-mode', () => {
    const args = '--permission-mode plan'
    const { entry, draft } = doubaoDraft(args)
    expect(analyzeAgentChoiceWords('doubao', args.split(' ')).roles).not.toContain('uncertain')
    expect(agentPickerArgumentPermission(entry, draft)?.opaque).toBe(false)
    const next = editAgentPickerPermission(entry, draft, 'full-access')
    expect(next.arguments).toBe(bypass)
    expect(next.arguments).not.toContain('plan')
  })
})
