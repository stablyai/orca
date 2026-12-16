import { expect, it } from 'vitest'
import { botToolDetailsOf, resolveBotToolInput } from '../../main/bots/bot-tool-details'
import { applyBotToolConfigEdit, parseBotToolConfigEdit } from './bot-tool-config-edit'

it('keeps omitted masked values through an edit and removes only explicit nulls', () => {
  const headers = {
    name: 'notes',
    url: 'https://notes.example/mcp',
    headers: { Authorization: 'saved-token', 'X-Mode': 'old', 'X-Remove': 'obsolete' }
  }
  const headerEdit = parseBotToolConfigEdit('{"headers":{"x-mode":"new","x-remove":null}}')
  const headerInput = applyBotToolConfigEdit(
    botToolDetailsOf('.', headers, '').server,
    headerEdit,
    'darwin'
  )
  expect(resolveBotToolInput(headerInput, headers)).toEqual({
    name: 'notes',
    url: 'https://notes.example/mcp',
    transport: 'http',
    headers: { Authorization: 'saved-token', 'X-Mode': 'new' }
  })

  const env = {
    name: 'docs',
    command: 'docs-mcp',
    args: ['--stdio'],
    env: { TOKEN: 'saved-token', Mode: 'old' }
  }
  const envEdit = parseBotToolConfigEdit('{"env":{"MODE":"new"}}')
  const envInput = applyBotToolConfigEdit(botToolDetailsOf('.', env, '').server, envEdit, 'win32')
  expect(resolveBotToolInput(envInput, env, 'win32')).toEqual({
    name: 'docs',
    command: 'docs-mcp',
    args: ['--stdio'],
    env: { TOKEN: 'saved-token', Mode: 'new' }
  })
})
