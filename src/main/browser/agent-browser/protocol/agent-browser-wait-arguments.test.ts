import { describe, expect, it } from 'vitest'
import { agentBrowserWaitArguments } from './agent-browser-wait-arguments'

describe('agentBrowserWaitArguments', () => {
  it('lets a plain timed wait outlive the helper default process timeout', () => {
    expect(agentBrowserWaitArguments({ timeout: 120_000 })).toEqual({
      args: ['wait', '120000'],
      processTimeoutMs: 125_000
    })
  })

  it('keeps the helper default process timeout for a short plain timed wait', () => {
    expect(agentBrowserWaitArguments({ timeout: 500 })).toEqual({
      args: ['wait', '500'],
      processTimeoutMs: 90_000
    })
  })
})
