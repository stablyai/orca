import { describe, expect, it } from 'vitest'
import { DeepLinkState } from './deep-link-state'

const RUN = 'cbr_0123456789abcdef01234567'

describe('orca://cloud-bots/run deep links', () => {
  it('holds the latest run link until the renderer pulls it, and hands it on to another instance', () => {
    const state = new DeepLinkState()
    const published: unknown[] = []
    expect(state.accepts(`orca://cloud-bots/run?id=${RUN}&task=fix-retry-test`)).toBe(true)
    expect(
      state.capture([`orca://cloud-bots/run?id=${RUN}&task=fix-retry-test`], (link) =>
        published.push(link)
      )
    ).toBe(true)
    expect(published).toEqual([
      { kind: 'cloud-bot-run', link: { runId: RUN, taskKey: 'fix-retry-test' } }
    ])
    expect(state.drainArguments()).toEqual([`orca://cloud-bots/run?id=${RUN}&task=fix-retry-test`])
    expect(state.consumeCloudBotRun()).toBeNull()
    state.capture([`orca://cloud-bots/run?id=${RUN}`])
    expect(state.consumeCloudBotRun()).toEqual({ runId: RUN, taskKey: null })
    expect(state.consumeCloudBotRun()).toBeNull()
  })

  it('never claims a malformed run link', () => {
    const state = new DeepLinkState()
    expect(state.accepts(`orca://cloud-bots/run?id=${RUN}&action=takeover`)).toBe(false)
    expect(state.capture([`orca://cloud-bots/run?id=nope`])).toBe(false)
    expect(state.consumeCloudBotRun()).toBeNull()
  })
})
