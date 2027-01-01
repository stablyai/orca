// Somebody with full access changes a shared bot's settings; a Member and a connection that only chats
// do not, and what reaches the owner stays the owner's. Through the host's real sockets and stores.
import { describe, expect, it } from 'vitest'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'
import { matesComputer, refusedAsMember, rig, saveTeam, team } from './team-member-rig.test-support'
import { TEAMMATE } from './teammate-tabs.test-support'

withTeamSharingOn()

describe("a shared bot's settings", () => {
  it('changes and reads none of the settings somebody with full access does', async () => {
    const r = await rig()
    await saveTeam(r, team('admin'))
    const mate = await matesComputer(r)
    const { botId } = TEAMMATE
    const calls: [method: string, params: object][] = [
      ['bots.update', { botId, updates: { lookAround: { on: false } } }],
      ['bots.tidyUp.get', { botId }]
    ]
    await r.runtime.parts.commands.clientSettings.mutateAgentLaunch({
      type: 'arguments',
      agent: 'claude',
      value: '--owners-own-argument'
    })
    await r.runtime.parts.bots.records.update(botId, { permissionMode: 'ask' })
    const bot = () => r.runtime.parts.bots.records.list().find(({ id }) => id === botId)!
    const before = bot()
    const listed = async () => JSON.stringify(await mate.call('bots.list'))
    for (const [method, params] of calls) {
      const answer = await mate.call(method, params)
      expect(answer.ok ? '' : JSON.stringify(answer.error), method).toBe('')
      expect(await mate.call(method, { ...params, botId: 'another-bot' }), method).toMatchObject({
        ok: false
      })
    }
    expect(await listed()).toContain('"permissionMode":"ask"')
    expect(await listed()).toContain('"agentPermission":{"default"')
    expect(await listed()).not.toContain('owners-own-argument')
    // These stay the owner's.
    const members = [{ id: 'U1', name: 'Sam' }]
    const off = { needsPermission: false, taskComplete: false, couldNotFinish: false }
    for (const updates of [
      { permissionMode: 'full-access' },
      { members },
      { addMembers: members },
      { notifications: off },
      { projectId: 'project-1' },
      { projectSecretGrants: ['DEPLOY'] },
      { skillProjects: ['repo-1'] }
    ]) {
      expect(await mate.call('bots.update', { botId, updates })).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('Only the owner changes') }
      })
    }
    for (const field of [
      'permissionMode',
      'members',
      'notifications',
      'projectId',
      'skillProjects'
    ] as const) {
      expect(bot()[field]).toEqual(before[field])
    }
    await saveTeam(r, team('member'))
    const edit = { botId, text: 'Release notes are due on Friday' }
    for (const [method, params] of [...calls, ['bots.memory.edit', edit] as const]) {
      expect(await mate.call(method, params), method).toMatchObject(refusedAsMember)
    }
    expect(await listed()).not.toMatch(/permissionMode|lookAround|tidyUp|agentPermission/)
  })

  it('gives somebody whose connection only chats none of those settings', async () => {
    const r = await rig()
    await saveTeam(r, team('admin'))
    const mate = await matesComputer(r, { worksInWorkspaces: false })
    const { botId } = TEAMMATE
    const { records } = r.runtime.parts.bots
    await records.update(botId, { permissionMode: 'ask', lookAround: { on: false } })
    const before = records.list().find(({ id }) => id === botId)
    for (const updates of [
      { permissionMode: 'full-access' },
      { lookAround: { on: true } },
      { tidyUp: { on: false } },
      { itemsStale: 'never' },
      { agent: 'codex' },
      { avatarColor: '#112233' },
      // With something they may change, all of it is refused.
      { name: 'Two', lookAround: { on: true } }
    ]) {
      expect(
        await mate.call('bots.update', { botId, updates }),
        JSON.stringify(updates)
      ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/^(Only|Update)/) } })
    }
    expect(records.list().find(({ id }) => id === botId)).toEqual(before)
    // What they could change before stays, and its answer shows no more than the list.
    const renamed = await mate.call('bots.update', { botId, updates: { name: 'Two' } })
    expect(renamed).toMatchObject({ ok: true })
    for (const seen of [renamed, await mate.call('bots.list')]) {
      expect(JSON.stringify(seen)).not.toMatch(/permissionMode|lookAround|agentPermission/)
    }
  })
})
