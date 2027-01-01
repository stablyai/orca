// Somebody with full access changes a shared bot's settings; a Member and a connection that only chats
// do not, and what reaches the owner stays the owner's. Through the host's real sockets and stores.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'
import { matesComputer, refusedAsMember, rig, saveTeam, team } from './team-member-rig.test-support'
import { botShareTools } from './bot-share-connector-views'
import { TEAMMATE } from './teammate-tabs.test-support'

const levels = vi.hoisted(() => ({ released: true }))
vi.mock('#shared/bots/sharing/bot-levels-release', () => ({
  isBotLevelsReleased: () => levels.released
}))
beforeEach(() => {
  levels.released = true
})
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

  it('takes, refuses and lists what it did before the levels, until they are released', async () => {
    levels.released = false
    const r = await rig()
    await saveTeam(r, team('admin'))
    const mate = await matesComputer(r)
    const { botId } = TEAMMATE
    const { records } = r.runtime.parts.bots
    const bot = () => records.list().find(({ id }) => id === botId)!
    await records.update(botId, { permissionMode: 'ask', lookAround: { on: false } })
    const before = bot()
    for (const updates of [
      { permissionMode: 'full-access' },
      { members: [{ id: 'U1', name: 'Sam' }] },
      { projectId: 'project-1' },
      { projectSecretGrants: ['DEPLOY'] },
      { skillProjects: ['repo-1'] }
    ]) {
      expect(await mate.call('bots.update', { botId, updates })).toMatchObject({
        ok: false,
        error: { message: 'Only your owner changes your Who can ask or permissions, in Orca.' }
      })
    }
    expect(bot()).toEqual(before)
    for (const method of [
      'bots.avatar.upload',
      'bots.lookAround.lookNow',
      'bots.memory.edit',
      'bots.memory.forget',
      'bots.memory.history',
      'bots.memory.undo',
      'bots.tidyUp.get',
      'bots.tidyUp.now',
      'bots.tidyUp.undo'
    ]) {
      expect(await mate.call(method, { botId }), method).toMatchObject({
        ok: false,
        error: { message: `Method '${method}' is not available to a shared agent's teammates` }
      })
    }
    const off = { needsPermission: false, taskComplete: false, couldNotFinish: false }
    const taken = { lookAround: { on: true }, notifications: off }
    const answers = [
      await mate.call('bots.update', { botId, updates: taken }),
      await mate.call('bots.list')
    ]
    expect(answers).toMatchObject([{ ok: true }, { ok: true }])
    expect(bot()).toMatchObject(taken)
    expect(JSON.stringify(answers)).not.toMatch(/permissionMode|lookAround|agentPermission/)
    const phoneLike = await matesComputer(r, { worksInWorkspaces: false })
    expect(
      await phoneLike.call('bots.update', { botId, updates: { lookAround: { on: false } } })
    ).toMatchObject({ ok: true })
  })

  it('lists the connected apps’ own tool to nobody who sees them as apps', () => {
    const detail = 'https://backend.composio.dev/tool_router/t1/mcp'
    const own = [{ name: 'composio', detail, remote: true }]
    const listed = () => botShareTools({ agent: 'claude', own, inherited: [] }).own.length
    expect(listed()).toBe(0)
    levels.released = false
    expect(listed()).toBe(1)
  })
})
