import { expect, it } from 'vitest'
import { openClawSessionKey } from './openclaw-session-context'

const directory = { defaultId: 'main', agents: [{ id: 'main' }, { id: 'work' }] }

it('pins each conversation to the chosen Gateway agent, independent of the default', () => {
  expect(openClawSessionKey('a', 'work', directory)).toBe('agent:work:orca-oc-a')
  expect(openClawSessionKey('b', 'work', directory)).toBe('agent:work:orca-oc-b')
  expect(openClawSessionKey('a', 'main', directory)).toBe('agent:main:orca-oc-a')
})

it('never reroutes an unbound bot or a removed agent to the default', () => {
  expect(() => openClawSessionKey('a', null, directory)).toThrow(/Choose an available/)
  expect(() => openClawSessionKey('a', 'removed', directory)).toThrow(/Choose an available/)
  expect(() => openClawSessionKey('a', 'work:main', { agents: [{ id: 'work:main' }] })).toThrow(
    /Choose an available/
  )
})
