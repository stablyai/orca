import { expect, it } from 'vitest'
import { botSignInWhereText } from './bot-sign-in-where'

const here = { hostLabel: null, onThisComputer: true, windowsWithWslHost: false }

it('names the WSL host a bot is not signed in on', () => {
  expect(botSignInWhereText({ ...here, agent: 'Claude', hostLabel: 'Ubuntu (WSL)' })).toBe(
    'Claude isn’t signed in on Ubuntu (WSL).'
  )
})

it('says a Windows bot does not use a sign-in made in WSL', () => {
  expect(botSignInWhereText({ ...here, agent: 'Claude', windowsWithWslHost: true })).toBe(
    'Claude isn’t signed in on Windows. Signed in inside WSL? Make the bot on your WSL host instead.'
  )
})

it('says this computer when there is no WSL host to point at', () => {
  expect(botSignInWhereText({ ...here, agent: 'Codex' })).toBe(
    'Codex isn’t signed in on this computer.'
  )
})

it('never says this computer or Windows for a server bot whose name is unknown', () => {
  expect(
    botSignInWhereText({
      ...here,
      agent: 'Claude',
      onThisComputer: false,
      windowsWithWslHost: true
    })
  ).toBe('Claude isn’t signed in on the computer running this bot.')
})
