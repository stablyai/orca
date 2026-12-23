import { expect, it } from 'vitest'
import {
  CUSTOM_ACP_AGENT_LIMITS,
  createCustomAcpAgentId,
  type CustomAcpAgent
} from '../../../../../../shared/agent-launch/custom-acp/custom-acp-agent'
import {
  customAcpAgentDraftFrom,
  customAcpAgentDraftProblems,
  emptyCustomAcpAgentDraft,
  saveCustomAcpAgentDraft,
  type CustomAcpAgentDraft
} from './custom-acp-agent-draft'

const draft = (args: string[], env: Record<string, string> = {}): CustomAcpAgentDraft => ({
  ...emptyCustomAcpAgentDraft(),
  name: 'Mine',
  command: 'mine',
  args: args.map((value, key) => ({ key, value })),
  env: Object.entries(env).map(([name, value], key) => ({ key, name, value }))
})

it('holds Save while a value is too long for saved settings to keep', () => {
  expect(customAcpAgentDraftProblems(draft(['acp'])).has('tooLong')).toBe(false)
  const longArg = 'x'.repeat(CUSTOM_ACP_AGENT_LIMITS.arg + 1)
  expect(customAcpAgentDraftProblems(draft([longArg])).has('tooLong')).toBe(true)
  const longValue = 'x'.repeat(CUSTOM_ACP_AGENT_LIMITS.envValue + 1)
  expect(customAcpAgentDraftProblems(draft([], { MINE: longValue })).has('tooLong')).toBe(true)
})

it('saves an empty argument as written', () => {
  const [saved] = saveCustomAcpAgentDraft([], draft(['--prefix', '', 'input.txt']), () => 'abc')!
  expect(saved.args).toEqual(['--prefix', '', 'input.txt'])
})

it('applies only the edited fields to a row that changed while its draft was open', () => {
  const opened: CustomAcpAgent = {
    id: createCustomAcpAgentId(() => 'reg'),
    name: 'Reg',
    command: '/builds/1.0/reg',
    args: ['acp'],
    env: {},
    registry: { id: 'reg', version: '1.0' }
  }
  const renamed = { ...customAcpAgentDraftFrom(opened), name: 'Mine' }
  const updated = { ...opened, command: '/builds/2.0/reg', registry: { id: 'reg', version: '2.0' } }
  expect(saveCustomAcpAgentDraft([updated], renamed, () => 'abc')).toEqual([
    { ...updated, name: 'Mine' }
  ])
  expect(saveCustomAcpAgentDraft([], renamed, () => 'abc')).toBeNull()
})
