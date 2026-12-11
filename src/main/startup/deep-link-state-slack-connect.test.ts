import { describe, expect, it, vi } from 'vitest'
import { isSlackConnectDeepLink } from '../../shared/connectors/slack-connect-deep-link'
import { DeepLinkState } from './deep-link-state'

describe('DeepLinkState: a cloud bot reply’s Link your Slack account', () => {
  it('holds orca://slack/connect once, and nothing rides with it', () => {
    const state = new DeepLinkState()
    const publish = vi.fn()
    expect(state.capture(['orca', 'orca://slack/connect?user=U0OTHER#t=x'], publish)).toBe(true)
    expect(publish).toHaveBeenCalledWith({ kind: 'slack-connect' })
    expect(state.consumeSlackConnect()).toBe(true)
    expect(state.consumeSlackConnect()).toBe(false)
  })

  it('is not a connect trip’s return, and a trip’s return is not it', () => {
    expect(isSlackConnectDeepLink('orca://slack/connect')).toBe(true)
    expect(isSlackConnectDeepLink('orca://slack/link?t=abc')).toBe(false)
    expect(isSlackConnectDeepLink('https://slack/connect')).toBe(false)
    expect(isSlackConnectDeepLink('orca://linear/connect')).toBe(false)
    const state = new DeepLinkState()
    state.capture(['orca', 'orca://slack/connect'])
    expect(state.consumeConnectorLink()).toBeNull()
  })

  it('hands a pending one to another instance', () => {
    const state = new DeepLinkState()
    state.capture(['orca', 'orca://slack/connect'])
    expect(state.drainArguments()).toEqual(['orca://slack/connect'])
    expect(state.consumeSlackConnect()).toBe(false)
  })
})
