import { expect, it } from 'vitest'
import { watchHomeSummarySource } from './bot-home-summary-source-watch'
import { sameJournalCursor } from '../native-chat/agent-session-journal/replay/journal-cursor'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

it('invalidates an in-flight summary on real Home input without subscribing to or stopping the Home', async () => {
  const rig = await createQueuedMessageTestRig()
  let watching: ReturnType<typeof watchHomeSummarySource> | undefined
  try {
    const { journal } = await rig.host.conversation(HOST_TEST_SESSION)
    const cursor = journal.cursor()
    let admissible = true
    watching = watchHomeSummarySource(
      rig.host,
      HOST_TEST_SESSION,
      () => sameJournalCursor(cursor, journal.cursor()),
      () => {
        admissible = false
      }
    )
    expect(rig.host.reads.subscriberCount(HOST_TEST_SESSION)).toBe(0)
    await rig.workingSend()
    expect(await watching.changed).toBe('stale')
    expect(admissible).toBe(false)
    expect((await rig.host.currentWork(HOST_TEST_SESSION))?.working()).toBe(true)
    expect(rig.host.reads.subscriberCount(HOST_TEST_SESSION)).toBe(0)
  } finally {
    watching?.dispose()
    await rig.dispose()
  }
})
