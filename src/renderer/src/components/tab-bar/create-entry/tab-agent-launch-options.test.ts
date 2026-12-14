import { expect, it } from 'vitest'
import { agentPickerEntriesFromRows } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { Bot } from '../../../../../shared/bot-types'
import { buildBotChatLaunchOptions, matchingAgentLaunchOptions } from './tab-agent-launch-options'

it('keeps a bot side chat on a chat-capable CLI startable while a terminal connects', () => {
  const entries = agentPickerEntriesFromRows(
    [{ kind: 'cli', agent: 'codex', chat: true }],
    [],
    () => ({ terminal: {}, structured: {} }),
    (agent) => agent,
    'codex'
  )
  const options = buildBotChatLaunchOptions({ id: 'bot' } as Bot, entries)
  const [codex] = matchingAgentLaunchOptions(undefined, options, 'codex', true)
  expect(codex).toMatchObject({ row: { kind: 'chat' }, terminalWaiting: false })
  expect(codex?.disabled).toBeFalsy()
})
