// Somebody with full access changes a shared bot's settings; a Member and a connection that only chats
// do not, and what reaches the owner stays the owner's. Through the host's real sockets and stores.
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../runtime/rpc/core'
import { updateBot } from '../../runtime/rpc/methods/bots-update'
import { skillScanWithoutPaths } from '../skills/skill-scan-without-paths'
import { botHomeFolder } from '../workspaces/bot-home'
import type { OrcaServerSignIn } from '../../orca-profiles/orca-server-sign-in'
import { installOrcaServerSignIn } from '../../orca-profiles/orca-server-sign-in-slot'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'
import {
  matesComputer,
  refusedAsMember,
  rig,
  saveTeam,
  setLevel,
  team,
  type Rig
} from './team-member-rig.test-support'
import { botShareOwnLevel } from '#shared/bots/sharing/bot-share-role'
import { botShareTools } from './bot-share-connector-views'
import { botShareScopedView } from './bot-share-scoped-view'
import { rig as rigByHand, TEAMMATE } from './teammate-tabs.test-support'

const levels = vi.hoisted(() => ({ released: true }))
vi.mock('#shared/bots/sharing/bot-levels-release', () => ({
  isBotLevelsReleased: () => levels.released
}))
beforeEach(() => {
  levels.released = true
})
withTeamSharingOn()

/** The owner's project and repo on this computer, and one of each on a computer they reach over SSH. */
function withOwnersProjects(r: Rig): void {
  const on = (hostId: string, at: string) => ({
    project: { id: `project-${at}`, displayName: `Shop ${at}`, sourceRepoIds: [] },
    setup: { id: `setup-${at}`, projectId: `project-${at}`, hostId },
    repo: {
      id: `repo-${at}`,
      displayName: `shop-${at}`,
      path: join(tmpdir(), 'owners-own', at),
      ...(hostId === 'local' ? {} : { connectionId: 'target-1', executionHostId: hostId })
    }
  })
  const all = [on('local', '1'), on('ssh:target-1', 'ssh')]
  const repos = all.map(({ repo }) => repo)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields the choices and the scan read.
  const as = <T>(value: unknown) => value as T
  vi.spyOn(r.runtime, 'listProjects').mockReturnValue(as(all.map(({ project }) => project)))
  vi.spyOn(r.runtime, 'listVisibleProjectHostSetups').mockReturnValue(
    as(all.map(({ setup }) => setup))
  )
  vi.spyOn(r.runtime.parts.catalog, 'listVisibleRepos').mockReturnValue(as(repos))
  vi.spyOn(r.runtime.parts.catalog, 'listRepos').mockReturnValue(as(repos))
}
afterEach(() => {
  vi.restoreAllMocks()
  installOrcaServerSignIn(null)
})

describe("a shared bot's settings", () => {
  it('changes and reads none of the settings somebody with full access does', async () => {
    const r = await rig()
    withOwnersProjects(r)
    await setLevel(r, 'admin')
    const mate = await matesComputer(r)
    const { botId } = TEAMMATE
    const calls: [method: string, params: object][] = [
      ['bots.update', { botId, updates: { lookAround: { on: false } } }],
      ['bots.tidyUp.get', { botId }],
      ['bots.projectChoices', { botId }],
      ['bots.skillProjects.scan', { repoIds: [] }],
      ['bots.update', { botId, updates: { projectId: 'project-1', skillProjects: ['repo-1'] } }]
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
    // An older Orca of the owner's names no project: refused from the moment a teammate chose this one,
    // while its skills are still being linked too.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updateBot reads the runtime and the caller's scope of an owner's call.
    const owner = { runtime: r.runtime, callerScope: { kind: 'owner' } } as unknown as RpcContext
    const updates = { projectSecretGrants: ['DEPLOY'] }
    const grantsAtOnce: Promise<string>[] = []
    const stopWatching = r.runtime.parts.bots.onBotsWritten(() => {
      if (bot().projectId === 'project-1') {
        stopWatching()
        grantsAtOnce.push(
          updateBot({ botId, updates }, owner).then(
            () => 'granted',
            (error: Error) => error.message
          )
        )
      }
    })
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
      { notifications: off }
    ]) {
      expect(await mate.call('bots.update', { botId, updates })).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('Only the owner changes') }
      })
    }
    for (const field of ['permissionMode', 'members', 'notifications'] as const) {
      expect(bot()[field]).toEqual(before[field])
    }
    // A grant is for the project it was picked under, which the owner may have changed meanwhile.
    const grant = (forProjectId?: string) =>
      mate.call('bots.update', { botId, updates, ...(forProjectId ? { forProjectId } : {}) })
    expect(await grant()).toMatchObject({ ok: false })
    expect(await grant('project-2')).toMatchObject({ ok: false })
    expect(bot().projectSecretGrants ?? []).toEqual([])
    expect(await Promise.all(grantsAtOnce)).toEqual([expect.stringContaining('A teammate changed')])
    await expect(updateBot({ botId, updates }, owner)).rejects.toThrow('A teammate changed')
    expect(bot().projectSecretGrants ?? []).toEqual([])
    expect(await grant('project-1')).toMatchObject({ ok: true })
    expect(bot().projectSecretGrants).toEqual(['DEPLOY'])
    await setLevel(r, 'member')
    const edit = { botId, text: 'Release notes are due on Friday' }
    for (const [method, params] of [...calls, ['bots.memory.edit', edit] as const]) {
      expect(await mate.call(method, params), method).toMatchObject(refusedAsMember)
    }
    await r.runtime.parts.bots.records.update(botId, {
      lookAround: { ...bot().lookAround!, on: false, focus: 'owners-own-focus' }
    })
    expect(await mate.call('bots.list')).toMatchObject({
      result: { bots: [{ lookAround: { on: false, focus: '' } }] }
    })
    expect(await listed()).not.toMatch(
      /permissionMode|agentPermission|projectId|skillProjects|owners-own/
    )
  })

  it('offers and takes only projects on this computer, and names no others', async () => {
    const r = await rig()
    withOwnersProjects(r)
    await setLevel(r, 'admin')
    const mate = await matesComputer(r)
    const { botId } = TEAMMATE
    const { records } = r.runtime.parts.bots
    await mkdir(botHomeFolder(records.list().find(({ id }) => id === botId)!), { recursive: true })
    const update = (updates: object) => mate.call('bots.update', { botId, updates })
    // As the Skills page asks: without the bot.
    const scan = async () =>
      JSON.stringify(
        await mate.call('bots.skillProjects.scan', { repoIds: ['repo-1', 'repo-ssh'] })
      )
    expect(JSON.stringify(await mate.call('bots.projectChoices', { botId }))).not.toMatch(/ssh/i)
    for (const updates of [
      { projectId: 'project-ssh' },
      { skillProjects: ['repo-1', 'repo-ssh'] }
    ]) {
      expect(await update(updates)).toMatchObject({ ok: false })
    }
    expect(await scan()).toContain('shop-1')
    expect(await scan()).not.toContain('shop-ssh')
    // What the owner gave the bot stays choosable.
    await records.update(botId, { projectId: 'project-ssh', skillProjects: ['repo-ssh'] })
    expect(await update({ skillProjects: ['repo-ssh', 'repo-1'] })).toMatchObject({ ok: true })
    expect(await scan()).toContain('shop-ssh')
    expect(await scan()).not.toContain('owners-own')
  })

  it('names folders and skills without where the owner keeps them', async () => {
    const r = await rig()
    await setLevel(r, 'admin')
    const { botId } = TEAMMATE
    const { records } = r.runtime.parts.bots
    const home = botHomeFolder(records.list().find(({ id }) => id === botId)!)
    const skill = join(home, 'skills', 'offer-check')
    await mkdir(skill, { recursive: true })
    await writeFile(
      join(skill, 'SKILL.md'),
      '---\nname: offer-check\ndescription: Checks\n---\nCheck.\n'
    )
    const mate = await matesComputer(r)
    const seen = await mate.call('bots.skillProjects.scan', { botId, repoIds: [] })
    expect(seen).toMatchObject({
      ok: true,
      result: { own: { skillsDir: 'skills', skills: [{ name: 'offer-check' }] } }
    })
    expect(JSON.stringify(seen)).not.toContain(home)
    const shop = { repoId: 'r-1', name: 'shop', status: 'local' as const, skills: [] }
    const project = { ...shop, skillsDir: join(home, 'shop', 'skills') }
    expect(skillScanWithoutPaths({ projects: [project] }).projects).toEqual([
      { ...shop, skillsDir: 'skills' }
    ])
    await rm(home, { recursive: true })
    const failed = await mate.call('bots.skillProjects.scan', { botId, repoIds: [] })
    expect(failed).toMatchObject({ ok: false })
    expect(JSON.stringify(failed)).not.toContain(home)
  })

  it('gives somebody whose connection only chats none of those settings', async () => {
    const r = await rig()
    await setLevel(r, 'admin')
    const mate = await matesComputer(r, { worksInWorkspaces: false })
    const { botId } = TEAMMATE
    const { records } = r.runtime.parts.bots
    const projects = { projectId: 'project-1', skillProjects: ['repo-1'] }
    await records.update(botId, { permissionMode: 'ask', lookAround: { on: false }, ...projects })
    const before = records.list().find(({ id }) => id === botId)
    for (const updates of [
      { permissionMode: 'full-access' },
      { lookAround: { on: true } },
      { tidyUp: { on: false } },
      { itemsStale: 'never' },
      { agent: 'codex' },
      { avatarColor: '#112233' },
      { projectId: null },
      { projectSecretGrants: ['DEPLOY'] },
      { skillProjects: [] },
      // With something they may change, all of it is refused.
      { name: 'Two', lookAround: { on: true } }
    ]) {
      expect(
        await mate.call('bots.update', { botId, forProjectId: 'project-1', updates }),
        JSON.stringify(updates)
      ).toMatchObject({ ok: false, error: { message: expect.stringMatching(/^(Only|Update)/) } })
    }
    expect(records.list().find(({ id }) => id === botId)).toEqual(before)
    // What they could change before stays, and its answer shows no more than the list.
    const renamed = await mate.call('bots.update', { botId, updates: { name: 'Two' } })
    expect(renamed.ok).toBe(true)
    for (const seen of [renamed, await mate.call('bots.list')]) {
      expect(JSON.stringify(seen)).not.toMatch(
        /permissionMode|lookAround|agentPermission|project-1|repo-1/
      )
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
      'bots.projectChoices',
      'bots.skillProjects.scan',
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
    await records.update(botId, { lookAround: { focus: 'the owner’s own words' } })
    const answers = [
      await mate.call('bots.update', { botId, updates: taken }),
      await mate.call('bots.list')
    ]
    expect(answers).toMatchObject([{ ok: true }, { ok: true }])
    expect(bot()).toMatchObject(taken)
    expect(JSON.stringify(answers)).not.toMatch(/permissionMode|own words|agentPermission/)
    // Paused, it reads as paused, so they can resume it.
    for (const on of [false, true]) {
      const schedules = { lookAround: { on }, tidyUp: { on } }
      const shown = { botId, updates: schedules }
      expect(await mate.call('bots.update', shown)).toMatchObject({ result: { bot: schedules } })
      expect(await mate.call('bots.list')).toMatchObject({ result: { bots: [schedules] } })
    }
    // The owner's own window says which project an edit was for; nothing is refused for it yet.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updateBot reads the runtime and the caller's scope of an owner's call.
    const owner = { runtime: r.runtime, callerScope: { kind: 'owner' } } as unknown as RpcContext
    const grants = {
      botId,
      forProjectId: 'project-2',
      updates: { projectSecretGrants: ['DEPLOY'] }
    }
    await updateBot(grants, owner)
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

  it('shows a Member nobody’s mail address, and an Admin the people as before', async () => {
    const r = await rigByHand()
    await r.runtime.parts.bots.records.update(TEAMMATE.botId, ({ shares = [] }) => ({
      shares: shares.map((share) => ({
        ...share,
        ...(share.kind === 'account' ? { name: undefined, acceptedAt: 1 } : {}),
        email: `${share.shareId}@example.com`
      }))
    }))
    const mate = await matesComputer(r)
    const { botId } = TEAMMATE
    const reads = async () => {
      const answers = [
        await mate.call('bots.list'),
        await mate.call('bots.chatTree', { botId }),
        await mate.call('bots.chats.search', { botId, query: 'e' }),
        await mate.call('bots.items.owner.list', { botId })
      ]
      expect(answers.map(({ ok }) => ok)).toEqual([true, true, true, true])
      return JSON.stringify(answers)
    }
    expect(await reads()).toContain('@example.com')
    await setLevel(r, 'member')
    expect(await reads()).not.toContain('@example.com')

    const scope = { kind: 'bot-share', ...TEAMMATE, workspaceTier: true } as const
    const accounts = (member: boolean) => {
      const seen = botShareScopedView({
        callerScope: member ? { ...scope, member } : scope,
        runtime: r.runtime
      })!
      const bots = r.runtime.parts.bots.records.list()
      const [bot] = seen['bots.list'](
        bots.map((one) => ({
          ...one,
          members: [
            { id: 'U7', name: 'maya@example.com' },
            { id: 'R1', name: '@Support', kind: 'role' },
            { id: 'R2', name: '@Teammate', kind: 'role' }
          ],
          google: true,
          googleAccounts: ['maya@example.com'],
          pluginAccounts: [
            { id: 'p1', pluginKey: 'acme.app', appName: 'App', name: 'maya@example.com' },
            { id: 'p2', pluginKey: 'acme.app', appName: 'App', name: 'Team line' }
          ]
        }))
      )
      const status = seen['google.status'].view({
        client: null,
        accounts: [
          {
            email: 'maya@example.com',
            status: 'connected',
            services: [],
            checkedAt: 1,
            connectedAt: 1
          }
        ],
        defaultAccount: 'maya@example.com',
        bots: [{ id: TEAMMATE.botId, name: 'Scout', accounts: ['maya@example.com'] }]
      })
      const plugin = seen['bots.plugin.state']({
        apps: [],
        accounts: ['maya@example.com', 'Maya'].map((name, at) => ({
          id: `p${at}`,
          botId: TEAMMATE.botId,
          state: 'connected',
          owner: { id: name, name }
        }))
      })
      const ownerName = 'maya@example.com'
      const installed = { state: 'installed', teamId: 'T1', appId: 'A1', botUserId: 'U1' } as const
      const slack = seen['bots.slack.state']({
        ...installed,
        installerUserId: 'U2',
        installerName: ownerName,
        poster: { name: ownerName }
      })
      const telegram = seen['bots.telegram.state']({
        bots: [
          {
            telegramBotId: '1',
            botId: TEAMMATE.botId,
            botUsername: 'scout',
            ownerName,
            pollState: 'connected'
          }
        ]
      })
      const lark = seen['bots.lark.state']({
        apps: [
          { appId: 'a', region: 'lark', botId: TEAMMATE.botId, ownerName, wsState: 'connected' }
        ]
      })
      return JSON.stringify([bot, status, plugin, slack, telegram, lark])
    }
    expect(accounts(false).match(/"name":"maya@example.com"/g)).toHaveLength(4)
    expect(accounts(false).match(/(owner|installer)Name":"maya@example.com"/g)).toHaveLength(3)
    expect(accounts(true).match(/[^"]*@[^"]*/g)).toEqual(['@Support', '@Teammate'])
    expect(accounts(true)).toMatch(/"name":"Team line".*"name":"Maya"/)
  })

  it('counts a level only once it is saved', async () => {
    const r = await rigByHand()
    const roles = r.runtime.parts.bots.records.shareRoles
    await setLevel(r, 'member')
    const disk = Promise.withResolvers<void>()
    const save = vi.spyOn(r.profile, 'flushPendingOrThrowAsync').mockReturnValue(disk.promise)
    const raised = setLevel(r, 'admin')
    await vi.waitFor(() => expect(save).toHaveBeenCalled())
    expect(roles.accessOf(TEAMMATE)).toBe('member')
    disk.reject(new Error('disk is full'))
    await expect(raised).rejects.toThrow('disk is full')
    expect(roles.accessOf(TEAMMATE)).toBe('member')
    save.mockRestore()
    await setLevel(r, 'admin')
    expect(roles.accessOf(TEAMMATE)).toBe('full')
  })
})

describe('who has the bot', () => {
  it('lets an Admin add and take off Members alone', async () => {
    const r = await rigByHand()
    const { botId } = TEAMMATE
    const shares = () =>
      r.runtime.parts.bots.records.list().find((bot) => bot.id === botId)?.shares ?? []
    const idOf = (email: string) => shares().find((share) => share.email === email)?.shareId
    const mate = await matesComputer(r)
    const add = (email: string) => mate.call('bots.teamShares.add', { botId, emails: [email] })
    const take = (shareId?: string) => mate.call('bots.teamShares.remove', { botId, shareId })
    levels.released = false
    expect(await add('no@example.com')).toMatchObject({ ok: false })
    levels.released = true
    await saveTeam(r, team(null))
    const told = vi.spyOn(r.runtime.parts.bots.teamBotReports, 'add')

    expect(await add('kim@example.com')).toMatchObject({
      ok: true,
      result: { bot: { shareViewer: { people: expect.any(Array) } } }
    })
    const kim = shares().find((share) => share.email === 'kim@example.com')
    expect(kim).toMatchObject({ level: 'member', addedBy: { email: expect.any(String) } })
    // What an Admin reads leaves out who added whom, and everybody's chats.
    const read = JSON.stringify(await mate.call('bots.list'))
    expect(read).toContain('kim@example.com')
    expect(read).not.toContain('addedBy')

    const other = shares().find(
      (share) => share.kind === 'account' && share.accountId !== TEAMMATE.accountId
    )
    expect(other && botShareOwnLevel(other)).toBe('admin')
    const before = shares().length
    expect(await take(other?.shareId)).toMatchObject({ ok: false })
    expect(shares()).toHaveLength(before)
    const own = { botId, shareId: idOf('kim@example.com'), level: 'admin' }
    expect(await mate.call('bots.teamShares.setLevel', own)).toMatchObject({ ok: false })
    expect(await take(kim?.shareId)).toMatchObject({ ok: true })
    expect(shares()).toHaveLength(before - 1)
    // The team's audit log names the Admin, never the owner.
    expect(
      told.mock.calls.flat(2).map(({ event }) => [event.action, event.actor, event.byEmail])
    ).toEqual([
      ['access_given', TEAMMATE.accountId, true],
      ['access_removed', TEAMMATE.accountId, true]
    ])

    await setLevel(r, 'member')
    expect(await add('no@example.com')).toMatchObject(refusedAsMember)
    expect(JSON.stringify(await mate.call('bots.list'))).not.toContain('"people"')
  })

  it('changes nothing for an Admin made a Member while the change waits to be saved', async () => {
    const r = await rigByHand()
    const { botId } = TEAMMATE
    const { records } = r.runtime.parts.bots
    const shares = () => records.list().find((bot) => bot.id === botId)?.shares ?? []
    const row = { kind: 'account' as const, level: 'member' as const, addedAt: 1 }
    const kim = { ...row, shareId: 'kim', accountId: 'usr_kim', email: 'kim@example.com' }
    const lee = { ...row, shareId: 'lee', accountId: 'usr_lee', email: 'lee@example.com' }
    await records.update(botId, (saved) => ({
      shares: [...(saved.shares ?? []), kim, { ...lee, declinedAt: 2 }]
    }))
    const mate = await matesComputer(r)
    const update = records.update.bind(records)
    for (const [method, params] of [
      ['add', { emails: ['new@example.com'] }],
      ['resend', { shareId: 'lee' }],
      ['remove', { shareId: 'kim' }]
    ] as const) {
      await setLevel(r, 'admin')
      const before = shares().map(({ shareId }) => shareId)
      let saving: ReturnType<typeof update> | undefined
      vi.spyOn(records, 'update').mockImplementationOnce(async (...change) => {
        await update(botId, (saved) => ({
          shares: saved.shares?.map((share) =>
            share.kind === 'account' && share.accountId === TEAMMATE.accountId
              ? { ...share, level: 'member' }
              : share
          )
        }))
        saving = update(...change)
        return saving
      })
      // Their connection ends with the level, so how the change itself went is asked of the host.
      await mate.call(`bots.teamShares.${method}`, { botId, ...params }).catch(() => null)
      await expect(saving, method).rejects.toThrow('Only an Admin can do this.')
      expect(
        shares().map(({ shareId }) => shareId),
        method
      ).toEqual(before)
    }
  })

  it('leaves whoever has the bot in any way as they are when an Admin adds them', async () => {
    const r = await rigByHand()
    const { botId } = TEAMMATE
    const { records } = r.runtime.parts.bots
    const shares = () => records.list().find((bot) => bot.id === botId)?.shares ?? []
    const row = { kind: 'account' as const, addedAt: 1 }
    await records.update(botId, (saved) => ({
      shares: [
        ...(saved.shares ?? []),
        { ...row, shareId: 'team-k-kim', accountId: 'usr_kim', email: 'kim@example.com' },
        { ...row, shareId: 'lee', accountId: 'usr_lee', email: 'lee@example.com', declinedAt: 2 },
        { kind: 'invite', shareId: 'asked', email: 'asked@example.com', addedAt: 1 }
      ]
    }))
    // Offered to her through the team; she has not answered yet.
    const ann = { accountId: 'usr_ann', email: 'ann@example.com', role: 'admin' as const }
    await saveTeam(r, { ...team(null), people: [ann] })
    const before = shares()
    const mate = await matesComputer(r)
    const listed = [...before, ann].map(({ email }) => email)
    const add = (emails: string[]) => mate.call('bots.teamShares.add', { botId, emails })
    // The owner's sign-in loads on first use, as right after a start.
    const status = () => ({ state: 'signed-in', email: 'Owner@example.com' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the add reads only the status.
    const signIn = { status, dispose: () => undefined } as unknown as OrcaServerSignIn
    installOrcaServerSignIn(async () => signIn)
    expect(await add([ann.email])).toMatchObject({ ok: false })
    expect(await add([...listed, 'owner@example.com'])).toMatchObject({ ok: false })
    expect(await add([...listed, 'new@example.com'])).toMatchObject({ ok: true })
    expect(shares().slice(0, -1)).toEqual(before)
    expect(shares().at(-1)).toMatchObject({ email: 'new@example.com', level: 'member' })
    for (const method of ['remove', 'resend']) {
      const team = { botId, shareId: 'team-k-kim' }
      expect(await mate.call(`bots.teamShares.${method}`, team)).toMatchObject({ ok: false })
    }
    expect(shares().slice(0, -1)).toEqual(before)

    // Told of somebody by hand whom the team has too, and of nobody else in it.
    await records.update(botId, ({ shares: saved = [] }) => ({
      shares: [
        ...saved,
        { ...row, shareId: 'mia', accountId: 'usr_mia', email: 'mia@example.com', level: 'member' }
      ]
    }))
    const mia = { accountId: 'usr_mia', email: 'mia@acme.example', role: 'member' as const }
    await saveTeam(r, { ...team(null), people: [ann, mia] })
    const listing = JSON.stringify(await mate.call('bots.list'))
    expect(listing).toContain('"teamHasToo":["mia"]')
    expect(listing).not.toContain(ann.accountId)
    // An Admin's chats-only phone gets neither the list nor whom the team has too.
    const phone = botShareScopedView({
      callerScope: { kind: 'bot-share', ...TEAMMATE },
      runtime: r.runtime
    })!['bots.list'](records.list())[0]?.shareViewer
    expect([phone?.role, phone?.people, phone?.teamHasToo]).toEqual(['admin', undefined, undefined])
  })
})
