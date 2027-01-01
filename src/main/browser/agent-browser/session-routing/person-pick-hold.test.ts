import { expect, it } from 'vitest'
import { runWithActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import { activeRpcBrowserPagePicker } from './person-pick-hold'

const CLI = { kind: 'local-cli' } as const

it('picks for the agent when its CLI calls, and for the person when a plugin does', () => {
  expect(runWithActiveRpcCaller(CLI, activeRpcBrowserPagePicker)).toBe('agent')
  expect(
    runWithActiveRpcCaller(CLI, activeRpcBrowserPagePicker, undefined, undefined, false, undefined, true)
  ).toBe('person')
  expect(runWithActiveRpcCaller({ kind: 'desktop' }, activeRpcBrowserPagePicker)).toBe('person')
  expect(activeRpcBrowserPagePicker()).toBe('person')
})
