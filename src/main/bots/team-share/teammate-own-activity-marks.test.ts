// A workspace teammate's Activity and item marks are their own (teammate-rules.ts rule 6): they call the
// same mark methods the owner does, and nothing they mark moves his. Their mark notice reaches them
// alone. Through the real dispatcher, runtime and profile store.
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'

afterEach(settleTeammateRig)

const Marks = z.looseObject({
  marks: z.looseObject({ acknowledgedAgentsByPaneKey: z.record(z.string(), z.number()) }).optional()
})
const PANE = 'tab-1:leaf-1'

const marksChanged = (replies: unknown[]) =>
  replies.filter(
    (reply) =>
      z.object({ result: z.looseObject({ type: z.string() }) }).safeParse(reply).data?.result
        .type === 'activityMarksChanged'
  ).length

it('takes a teammate’s Activity read as their own, leaving the owner’s marks as they were', async () => {
  const r = await rig()
  const owners = () => JSON.stringify(r.profile.getUI().acknowledgedAgentsByPaneKey ?? {})
  const before = owners()
  const mates = r.stream('mate-desk', 'runtime.clientEvents.subscribe', {})
  const ownerDesk = r.stream('owner-desk', 'runtime.clientEvents.subscribe', {})
  await vi.waitFor(() => expect(mates.length && ownerDesk.length).toBeGreaterThan(0))

  await r.call('mate-desk', 'agentActivity.mark', {
    patch: { acknowledgedAgentsByPaneKey: { [PANE]: 1000 } }
  })

  const read = (deviceId: string) =>
    r
      .call(deviceId, 'agentActivity.marks', {})
      .then((result) => Marks.parse(result).marks?.acknowledgedAgentsByPaneKey ?? {})
  expect(await read('mate-desk')).toEqual({ [PANE]: 1000 })
  expect(await read('owner-desk')).not.toHaveProperty(PANE)
  expect(owners()).toBe(before)
  // Their notice reaches their own stream, never the owner's.
  await vi.waitFor(() => expect(marksChanged(mates)).toBe(1))
  expect(marksChanged(ownerDesk)).toBe(0)
})

it('takes a teammate’s phone read and clear as their own, never through the owner’s window', async () => {
  const r = await rig()
  const ownerFields = () =>
    JSON.stringify({
      read: r.profile.getUI().acknowledgedAgentsByPaneKey ?? {},
      cleared: r.profile.getUI().activityClearedAtByPaneKey ?? {},
      unread: r.profile.getUI().manuallyUnreadTurnsByPaneKey ?? {}
    })
  const before = ownerFields()
  const viaWindow = vi.spyOn(r.runtime, 'applyAgentPaneActivity')

  await r.call('mate-phone', 'agentActivity.setRead', {
    paneKeys: [PANE],
    read: true,
    upToTimestamp: 1000
  })
  await r.call('mate-phone', 'agentActivity.clear', { paneKeys: [PANE] })

  const mine = r.profile.getUI().teammateActivityMarks?.[TEAMMATE.accountId]
  expect(mine?.acknowledgedAgentsByPaneKey).toEqual({ [PANE]: 1000 })
  expect(mine?.activityClearedAtByPaneKey?.[PANE]).toBeGreaterThan(0)
  expect(ownerFields()).toBe(before)
  expect(viaWindow).not.toHaveBeenCalled()
  // A manual unread needs the window's turn record, as the owner's windowless unread does.
  expect(
    (await r.send('mate-phone', 'agentActivity.setRead', { paneKeys: [PANE], read: false })).ok
  ).toBe(false)
  expect(ownerFields()).toBe(before)
})

it('keeps a teammate’s item mark on their own slot, the owner’s item marks untouched', async () => {
  const r = await rig()
  const bot = () => r.profile.getBots().find((entry) => entry.id === TEAMMATE.botId)!
  const before = JSON.stringify(bot().itemActivityMarks ?? {})

  await r.call('mate-desk', 'bots.items.owner.mark', {
    botId: TEAMMATE.botId,
    marks: { 'item-1': { cleared: 500 } }
  })

  expect(bot().itemActivityMarksBy?.[TEAMMATE.accountId]).toEqual({ 'item-1': { cleared: 500 } })
  expect(JSON.stringify(bot().itemActivityMarks ?? {})).toBe(before)
  // Their list reads their own marks back.
  const listed = z
    .object({ bots: z.array(z.looseObject({ itemActivityMarks: z.unknown() })) })
    .parse(await r.call('mate-desk', 'bots.list', undefined))
  expect(listed.bots[0]?.itemActivityMarks).toEqual({ 'item-1': { cleared: 500 } })
})

it('refuses a teammate the clone cancel methods, as it refuses repo.clone', async () => {
  const r = await rig()
  const operationId = '00000000-0000-4000-8000-000000000001'
  const codes: unknown[] = []
  for (const [method, params] of [
    ['repo.clone', { url: 'https://example.com/r.git', destination: '/tmp/x' }],
    [
      'repo.cloneCancellable',
      { url: 'https://example.com/r.git', destination: '/tmp/x', operationId }
    ],
    ['repo.cloneCancel', { operationId }]
  ] as const) {
    const reply = await r.send('mate-desk', method, params)
    codes.push(reply.ok ? 'ok' : reply.error.code)
  }
  expect(codes[0]).not.toBe('ok')
  expect(codes).toEqual([codes[0], codes[0], codes[0]])
})
