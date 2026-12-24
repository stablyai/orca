import { expect, it } from 'vitest'
import { botCreateDefaultUnavailableHint } from './bot-create-default-host'
import type { BotCreateHost } from './bot-create-hosts'

const host: BotCreateHost = { hostId: 'runtime:wsl-58211', label: 'Ubuntu (WSL)' }

it('tells the owner a sleeping default WSL host wakes when picked', () => {
  expect(botCreateDefaultUnavailableHint({ ...host, sleeping: true })).toBe(
    'Your default host Ubuntu (WSL) is asleep. Pick it to wake it and make the bot there.'
  )
})

it('asks the owner to connect an offline default host', () => {
  expect(botCreateDefaultUnavailableHint({ ...host, blocked: 'offline' })).toBe(
    'Your default host Ubuntu (WSL) isn’t connected. Connect it to make the bot there.'
  )
})
