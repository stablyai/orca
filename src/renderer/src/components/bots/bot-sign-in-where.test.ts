import { expect, it } from 'vitest'
import { botSignInWhereText } from './bot-sign-in-where'

it('names the WSL host a bot is not signed in on', () => {
  expect(
    botSignInWhereText({ agent: 'Claude', hostLabel: 'Ubuntu (WSL)', windowsWithWslHost: true })
  ).toBe('Claude isn’t signed in on Ubuntu (WSL).')
})

it('says a Windows bot does not use a sign-in made in WSL', () => {
  expect(botSignInWhereText({ agent: 'Claude', hostLabel: null, windowsWithWslHost: true })).toBe(
    'Claude isn’t signed in on Windows. Signed in to it in WSL? Make the bot on your WSL host instead.'
  )
})

it('says this computer when there is no WSL host to point at', () => {
  expect(botSignInWhereText({ agent: 'Codex', hostLabel: null, windowsWithWslHost: false })).toBe(
    'Codex isn’t signed in on this computer.'
  )
})
