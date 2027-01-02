import { expect, it } from 'vitest'
import {
  arrangeSessionSearchServers,
  orderSessionSearchServers,
  type SessionSearchComputerState
} from './session-search-computer-rollup'

const server = (name: string, state: SessionSearchComputerState) => ({ id: name, name, state })

it('keeps every row in place when a server is turned on', () => {
  const names = (gpu: SessionSearchComputerState): string[] =>
    orderSessionSearchServers([
      server('offline-box', 'offline'),
      server('lab-win', 'on'),
      server('gpu-runner', gpu),
      server('old-box', 'needs-update'),
      server('build-box', 'on')
    ]).map((entry) => entry.name)

  const order = ['build-box', 'gpu-runner', 'lab-win', 'old-box', 'offline-box']
  expect(names('off')).toEqual(order)
  expect(names('on')).toEqual(order)
})

it('turns on servers behind "Show more" and says one is hidden', () => {
  const servers = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => server(name, 'checking'))
  const states = { a: 'on', b: 'off', f: 'offline', g: 'off' } as const

  const collapsed = arrangeSessionSearchServers(servers, states, false)
  expect(collapsed.turnOn.map((entry) => entry.name)).toEqual(['b', 'g'])
  expect(collapsed).toMatchObject({ shownCount: 5, hiddenCount: 2, turnsOnHidden: true })
  expect(arrangeSessionSearchServers(servers, states, true).turnsOnHidden).toBe(false)
})
