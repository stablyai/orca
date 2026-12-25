// A terminal worker opens as its starter's tab, so one whose starter shares no agent here has nowhere
// to open and is refused; its chat worker runs with no tab. The owner's work always names him, so his
// never reaches the refusal, whatever the window is doing or wherever his call came from.
import { afterEach, expect, it } from 'vitest'
import {
  hostChatsOf,
  sessionCreator,
  stampedDispatch,
  startTerminalWorker,
  startWorker
} from './home-worker-start.test-support'
import { startTerminalsOnTheHost } from './teammate-terminals.test-support'
import { rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import { showBotSessionTab } from '../bot-session-tab-show'

afterEach(settleTeammateRig)

it('starts no one’s work from a removed teammate’s chat in a Home still shared with another', async () => {
  const r = await rig({ home: 'other' })
  startTerminalsOnTheHost(r)
  const theirs = await r.create('mate-desk', `id:${r.home}`)
  await r.runtime.bots.update(TEAMMATE.botId, (saved) => ({
    shares: saved.shares?.filter(
      (share) => share.kind !== 'account' || share.accountId !== TEAMMATE.accountId
    )
  }))
  const creator = sessionCreator(theirs)

  expect(stampedDispatch(r, creator).starter_person).toBe(`account:${TEAMMATE.accountId}`)
  const worker = await startWorker(r, creator, r.home)
  expect(await hostChatsOf(r, r.home)).not.toContain(worker.sessionId)
  expect(r.host.isSessionTabVisible(worker.sessionId)).toBe(false)
  await expect(startTerminalWorker(r, creator, r.home)).rejects.toMatchObject({
    code: 'worker_starter_unknown'
  })
  // Their chat itself is no one's tab in the Home: the agent showing it opens none of the owner's.
  expect(r.runtime.chatTabPersonOf(theirs)).toBe('no-one')
  await showBotSessionTab(r.runtime, r.runtime.bots.list()[0]!, theirs)
  expect(await hostChatsOf(r, r.home)).not.toContain(theirs)
})
