import { expect, it } from 'vitest'
import { openCodeAgentFileMayPickModel } from './agent-project-model-config-keys'

it('reads an agent file whose fence lines end in spaces or tabs, as OpenCode does', () => {
  for (const text of [
    '--- \nmodel: anthropic/claude-sonnet-4\n---\nPrompt\n',
    '---\nmodel: anthropic/claude-sonnet-4\n---\t\nPrompt\n'
  ]) {
    expect(openCodeAgentFileMayPickModel(text)).toBe(true)
  }
})
