// A bot set to answer its Slack threads only when @mentioned, on the real mute path.
import { describe, expect, it } from 'vitest'
import { readThreadMute } from '../external-conversations/external-conversation-link-writes'
import {
  botHome,
  connector,
  ELSEWHERE,
  FIRST,
  MUTED,
  SECOND,
  send,
  start,
  threadMuteStores
} from './connector-thread-mute-admission.test-fixture'

threadMuteStores()

describe('a bot set to answer its threads only when mentioned', () => {
  it('admits one turn per mention in every thread of its, with nothing kept on the thread', async () => {
    const store = await botHome({})
    const { deliver, turns } = connector(store, undefined, true, undefined, ['bot1'])

    const quiet = send(FIRST, 'fyi, the build is green')
    expect(await deliver(quiet)).toEqual(MUTED)
    // A resend replays the silence, never decided again.
    expect(await deliver(quiet)).toEqual(MUTED)
    await deliver(send(ELSEWHERE, 'same over here'))
    expect(turns).toEqual([])

    const mention = send(FIRST, 'can you look at the failing test', { mentioned: true })
    expect(await deliver(mention)).toEqual({ outcome: 'accepted' })
    expect(await deliver(mention)).toEqual({ outcome: 'accepted' })
    await deliver(send(FIRST, 'thanks'))
    // The other bot following the same thread still answers every reply.
    await deliver(send(SECOND, 'and you?'))
    expect(turns).toEqual(['can you look at the failing test', 'and you?'])
    expect(readThreadMute(store, FIRST)).toEqual({ botId: 'bot1', muted: false })
  })

  // A reply posted after the bot's turn ended comes as a fresh start, and is held the same way.
  it('silences a fresh start that says it has no mention, and keeps a legacy start', async () => {
    const store = await botHome({})
    const { deliver, starts } = connector(store, undefined, true, undefined, ['bot1'])

    expect(await deliver(start(FIRST, 'nice work', { mentioned: false }))).toEqual(MUTED)
    expect(await deliver(start(FIRST, 'can you rerun it', { mentioned: true }))).toEqual({
      outcome: 'accepted'
    })
    // An older cloud omits the fact, so its start keeps the admission it always had.
    expect(await deliver(start(FIRST, 'legacy shape'))).toEqual({ outcome: 'accepted' })
    expect(starts).toEqual(['can you rerun it', 'legacy shape'])
  })

  // No start before it writes this thread's link (the start writes its own), so the bot its place
  // names decides it.
  it("decides a fresh start to a thread with no link by its own bot's setting", async () => {
    const unlinked = { source: 'slack', externalId: 'T1:C1:1800000000.000500:U0BOT' } as const
    const store = await botHome({})
    const only = ['bot1']
    const { deliver, starts } = connector(store, undefined, true, undefined, only)

    expect(await deliver(start(unlinked, 'nice work', { mentioned: false }))).toEqual(MUTED)
    expect(await deliver(start(unlinked, 'can you rerun it', { mentioned: true }))).toEqual({
      outcome: 'accepted'
    })
    expect(await deliver(start(unlinked, 'legacy shape'))).toEqual({ outcome: 'accepted' })
    // Another bot's setting never silences this one's start.
    only.splice(0, 1, 'bot2')
    expect(await deliver(start(unlinked, 'looks good', { mentioned: false }))).toEqual({
      outcome: 'accepted'
    })
    expect(starts).toEqual(['can you rerun it', 'legacy shape', 'looks good'])
    expect(readThreadMute(store, unlinked)).toBeNull()
  })

  it('answers every reply again once the setting is off', async () => {
    const store = await botHome({})
    const only = ['bot1']
    const { deliver, turns } = connector(store, undefined, true, undefined, only)
    await deliver(send(FIRST, 'fyi'))
    only.length = 0
    await deliver(send(FIRST, 'what do you think?'))
    expect(turns).toEqual(['what do you think?'])
  })
})
