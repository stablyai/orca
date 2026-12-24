import { expect, it } from 'vitest'
import { getAgentModelProbeSpec } from '../../../shared/agent-session/options/model-catalog/agent-model-probe-spec'
import { finalizeModelDiscoveryOutput } from './commit-message-model-discovery-policy'

// A shell function colors the tab and titles it, then starts the agent, whose listing ends that line.
const COMMAND_ESCAPES = '\u001b]1337;SetColors=tab=ff0000\u0007\u001b]0;my agent\u0007'

it.each([
  [
    'opencode',
    'anthropic/claude-sonnet-4-5\nopenai/gpt-5\n',
    ['anthropic/claude-sonnet-4-5', 'openai/gpt-5']
  ],
  ['grok', 'Available models:\n* grok-4.7 (default)\n- grok-code\n', ['grok-4.7', 'grok-code']]
] as const)(
  'reads a %s listing glued behind a Command’s terminal escapes',
  (agent, listing, ids) => {
    const spec = getAgentModelProbeSpec(agent)
    expect(spec).toBeDefined()
    const result = spec && finalizeModelDiscoveryOutput(spec, COMMAND_ESCAPES + listing, '', 0)
    expect(result?.success && result.catalogOrigin).toBe('probe')
    expect(result?.success && result.models.map((model) => model.id)).toEqual(
      expect.arrayContaining([...ids])
    )
  }
)

it('reads a listing printed to stderr behind a Command’s terminal escapes', () => {
  const spec = getAgentModelProbeSpec('opencode')
  expect(spec).toBeDefined()
  const result =
    spec && finalizeModelDiscoveryOutput(spec, '', `${COMMAND_ESCAPES}openai/gpt-5\n`, 0)
  expect(result?.success && result.catalogOrigin).toBe('probe')
  expect(result?.success && result.models.map((model) => model.id)).toContain('openai/gpt-5')
})
