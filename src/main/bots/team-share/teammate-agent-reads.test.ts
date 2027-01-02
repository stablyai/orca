// What a teammate reads of the shared agent by naming it: a check missed here hands out the work of the
// owner's other agents, or to a Member of other people's chats.
import { afterEach, expect, it, vi } from 'vitest'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { matesComputer, rig, saveTeam, team } from './team-member-rig.test-support'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'
import { B, O } from './teammate-tabs.test-support'

withTeamSharingOn()
afterEach(() => vi.restoreAllMocks())

it('reads the workers of the bot’s chats alone, and a Member of the chats they see', async () => {
  const r = await rig()
  await saveTeam(r, team('admin'))
  const mate = await matesComputer(r)
  // The records are read on another thread, which tests don't build: here a call let through ends at it.
  vi.spyOn(orchestrationReader(), 'read').mockRejectedValue(new Error('let through'))
  const letThrough = { ok: false, error: { message: 'let through' } }
  const notFound = { ok: false, error: { code: 'not_found' } }
  for (const [saved, ofTheOwnersChat] of [
    [team('admin'), letThrough],
    [team('member'), notFound]
  ] as const) {
    await saveTeam(r, saved)
    const workersOf = (session: string) => mate.call('orchestration.sessionWorkers', { session })
    expect(await workersOf(B)).toMatchObject(letThrough)
    expect(await workersOf(O)).toMatchObject(ofTheOwnersChat)
    expect(await workersOf('not-the-agents')).toMatchObject(notFound)
  }
})
