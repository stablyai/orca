import { expect, it } from 'vitest'
import { resolveOpenCodeLaunchModelConfig } from './opencode-launch-model-config'
import { parseAgentReply } from './opencode-launch-model-context'

const model = 'openai/gpt-5'

function resolveWithoutPrimaryAgent(config: object, effort?: string): unknown {
  const content = resolveOpenCodeLaunchModelConfig({
    configContent: JSON.stringify(config),
    model,
    effort
  })
  return content === null ? null : JSON.parse(content)
}

// OpenCode drops a legacy entry's permission denies when a native entry has the same name.
it.each(['agent', 'mode'])('adds no native build entry over a legacy %s.build', (key) => {
  const config = { [key]: { build: { permission: { edit: 'deny' } } } }
  expect(resolveWithoutPrimaryAgent(config)).toEqual({ ...config, model })
})

it('keeps the native build permissions when it replaces the model', () => {
  const permissions = [{ action: 'edit', resource: '*', effect: 'deny' }]
  expect(
    resolveWithoutPrimaryAgent({ agents: { build: { model: 'other/model', permissions } } })
  ).toEqual({ model, agents: { build: { model, permissions } } })
})

it('matches echoed OpenCode directories across trailing slashes, symlinks, macOS /private/tmp, and Windows syntax', () => {
  const reply = (directory: string) => ({ location: { directory }, data: [{ id: 'lead' }] })
  expect(parseAgentReply('/home/user/repo/', reply('/home/user/repo'), 'linux')).toEqual({
    primaryAgent: 'lead'
  })
  expect(parseAgentReply('/home/user/Repo', reply('/home/user/repo'), 'linux')).toBeNull()
  expect(parseAgentReply('/tmp/repo/', reply('/private/tmp/repo'), 'darwin')).toEqual({
    primaryAgent: 'lead'
  })
  expect(
    parseAgentReply(
      ['/var/folders/x/repo/', '/private/var/folders/x/repo'],
      reply('/private/var/folders/x/repo'),
      'darwin'
    )
  ).toEqual({ primaryAgent: 'lead' })
  expect(parseAgentReply('c:/Repo/', reply('C:\\Repo'), 'win32')).toEqual({
    primaryAgent: 'lead'
  })
  expect(parseAgentReply('/tmp/repo', reply('/tmp/other'), 'darwin')).toBeNull()
})
