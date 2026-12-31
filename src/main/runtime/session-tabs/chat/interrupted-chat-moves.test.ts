// A chat's record and its tab are saved in two databases. Real stores, a move stopped at each write,
// then a restart: the chat must be in one workspace, whichever one that is.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/structured-agent-session-projection'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { initOrcaProfilePaths } from '../../../orca-profiles/profile-storage-paths'
import { createStore, makeRepo } from '../../../persistence/persistence-test-harness'
import {
  B as CHAT,
  openAuthorityRuntime,
  physicalReload,
  root,
  type AuthorityRig
} from '../../agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import {
  seedTestAgentSessionRecordStore,
  withTestAgentSessionDatabase
} from '../../agent-session/records/agent-session-record-store-persistence.test-fixture'
import { withChatTabChanges } from './agent-session-tab-layout'

const TAB = structuredAgentSessionTabId(CHAT)
/** Not the id on record for the chat, so a restore can open a second tab under that one. */
const OTHER_TAB = 'tab-saved-under-another-id'
const REPOS = ['from', 'to', 'third'] as const
type Repo = (typeof REPOS)[number]
const at = (repo: Repo) => `${repo}::${join(root, repo)}`
const stopped = () => new Promise<never>(() => {})

/** Folder projects, with one chat whose record and tab each start in the workspace named. */
async function chatRig(
  place: { record: Repo; tabs: Partial<Record<Repo, string>> } = {
    record: 'from',
    tabs: { from: TAB }
  }
): Promise<AuthorityRig> {
  const profile = createStore()
  initOrcaProfilePaths()
  for (const id of REPOS) {
    mkdirSync(join(root, id))
    profile.addRepo(makeRepo({ id, path: join(root, id), kind: 'folder' }))
  }
  const record = agentSessionRecordFixture(
    agentSessionLeaseFixture({
      sessionId: CHAT,
      ownerProcess: null,
      reservedSpawnToken: null,
      claimStatus: 'released'
    })
  )
  await seedTestAgentSessionRecordStore(root, {
    records: [
      {
        ...record,
        // An interrupted move saved this first.
        ...(place.record === 'to' ? { launchDirectory: join(root, 'from') } : {}),
        location: {
          ...record.location,
          workspaceId: at(place.record),
          workspaceKind: 'git-worktree'
        }
      }
    ],
    sessionTabs: [{ tabId: TAB, sessionId: CHAT }]
  })
  const saved = REPOS.reduce((session, repo) => {
    const tabId = place.tabs[repo]
    const open = tabId && { open: { sessionId: CHAT, agent: 'codex' as const, tabId } }
    return (open && withChatTabChanges('local', session, at(repo), [open])) || session
  }, getDefaultWorkspaceSession())
  profile.parts.sessionSnapshots.setWorkspaceSession(saved)
  await profile.flushPendingOrThrowAsync()
  return openAuthorityRuntime({ profile, workspace: at('from'), groupId: '', folderId: '' })
}

const move = (rig: AuthorityRig) =>
  rig.runtime.parts.layout.applyLayoutCommand({
    type: 'moveTabToWorkspace',
    workspace: at('from'),
    toWorkspace: at('to'),
    tabs: [{ tabId: TAB, newTabId: TAB, newEntityId: CHAT }]
  })

function placesOf(rig: AuthorityRig) {
  const saved = rig.profile.getWorkspaceSession('local').unifiedTabs ?? {}
  return {
    record: rig.store.getConversation(CHAT)?.location.workspaceId.split('::')[0],
    tabs: Object.entries(saved).flatMap(([workspace, tabs]) =>
      tabs.filter((tab) => tab.entityId === CHAT).map(() => workspace.split('::')[0])
    ),
    visible: rig.host.tabs.isSessionTabVisible(CHAT)
  }
}
const IN_TO = { record: 'to', tabs: ['to'], visible: true }
const IN_FROM = { record: 'from', tabs: ['from'], visible: true }

describe('a chat move that stops partway', () => {
  it('leaves the chat where it was when only its launch folder was saved', async () => {
    const rig = await chatRig()
    const rekey = vi.spyOn(rig.store, 'rekeyWorkspaceLocations').mockImplementation(stopped)
    void move(rig)
    await vi.waitFor(() => expect(rekey).toHaveBeenCalled())
    expect(rig.store.getRecord(CHAT)?.launchDirectory).toBe(join(root, 'from'))

    expect(placesOf(await physicalReload(rig))).toEqual(IN_FROM)
  })

  it('finishes when the record was saved and the tab was not, and stays put after that', async () => {
    const rig = await chatRig()
    const write = vi.spyOn(rig.profile, 'applyLayoutCommand').mockImplementation(stopped)
    void move(rig)
    await vi.waitFor(() => expect(write).toHaveBeenCalled())
    expect(placesOf(rig)).toEqual({ record: 'to', tabs: ['from'], visible: true })

    const fresh = await physicalReload(rig)
    expect(placesOf(fresh)).toEqual(IN_TO)
    expect(fresh.store.getRecord(CHAT)?.launchDirectory).toBe(join(root, 'from'))
    expect(placesOf(await physicalReload(fresh))).toEqual(IN_TO)
  })

  it('finishes when the tab’s write failed and so did taking the record back', async () => {
    const rig = await chatRig()
    vi.spyOn(rig.profile, 'applyLayoutCommand').mockRejectedValue(new Error('disk full'))
    const rekey = rig.store.rekeyWorkspaceLocations
    vi.spyOn(rig.store, 'rekeyWorkspaceLocations')
      .mockImplementationOnce(rekey)
      .mockRejectedValue(new Error('disk full'))
    await expect(move(rig)).rejects.toThrow('disk full')
    expect(placesOf(rig)).toEqual({ record: 'to', tabs: ['from'], visible: true })

    expect(placesOf(await physicalReload(rig))).toEqual(IN_TO)
  })

  it('takes the record back when the move throws right after saving it', async () => {
    const rig = await chatRig()
    vi.spyOn(rig.host.tabs, 'rekeyWorkspaceLocations').mockImplementationOnce(() => {
      throw new Error('stopped')
    })
    await expect(move(rig)).rejects.toThrow('stopped')

    expect(placesOf(rig)).toEqual(IN_FROM)
  })

  it('keeps a finished move', async () => {
    const rig = await chatRig()
    expect(await move(rig)).toMatchObject({ ok: true })
    expect(placesOf(rig)).toEqual(IN_TO)

    expect(placesOf(await physicalReload(rig))).toEqual(IN_TO)
  })

  it('does not send a chat back that was in the target before the failed move', async () => {
    const rig = await chatRig({ record: 'to', tabs: { from: TAB } })
    vi.spyOn(rig.profile, 'applyLayoutCommand').mockRejectedValue(new Error('disk full'))
    await expect(move(rig)).rejects.toThrow('disk full')

    expect(placesOf(rig).record).toBe('to')
  })

  it('does not send a chat back when the move fails before writing anything', async () => {
    const rig = await chatRig({ record: 'to', tabs: { from: TAB } })
    vi.spyOn(rig.store, 'getConversation').mockImplementationOnce(() => {
      throw new Error('EIO')
    })
    await expect(move(rig)).rejects.toThrow('EIO')

    expect(placesOf(rig).record).toBe('to')
  })

  it('closes the tab left behind when an older Orca opened a second one', async () => {
    const rig = await chatRig({ record: 'to', tabs: { from: OTHER_TAB, to: TAB } })
    expect(placesOf(rig).tabs).toEqual(['from', 'to'])

    expect(placesOf(await physicalReload(rig))).toEqual(IN_TO)
  })

  it('keeps the tab that can be reached when the chat was going to an archived workspace', async () => {
    const rig = await chatRig({ record: 'to', tabs: { from: OTHER_TAB } })
    rig.profile.setWorktreeMeta(hostWorktreeTarget({ id: at('to'), hostId: 'local' }), {
      isArchived: true
    })

    const refused = await physicalReload(rig)
    expect(placesOf(refused).tabs).toEqual(['from', 'to'])
    expect(placesOf(await physicalReload(refused)).tabs).toEqual(['from', 'to'])
  })

  it('rewrites nothing when the workspace it was going to could not be read', async () => {
    const rig = await physicalReload(await chatRig({ record: 'to', tabs: { from: TAB } }), {
      restore: false
    })
    const { structuredSessionLocations: locations } = rig.runtime.parts.chatHost
    const resolve = locations.resolve.bind(locations)
    vi.spyOn(locations, 'resolve').mockImplementation((selector) =>
      selector === `id:${at('to')}` ? Promise.reject(new Error('EIO')) : resolve(selector)
    )
    await rig.runtime.parts.chats.restoreStructuredAgentSessionTabs()
    expect(placesOf(rig).record).toBe('to')
    expect(placesOf(rig).tabs).toContain('from')

    expect(placesOf(await physicalReload(rig))).toEqual(IN_TO)
  })

  it('stays with its tab when the workspace it was going to is gone', async () => {
    const rig = await chatRig({ record: 'to', tabs: { from: TAB } })
    rig.profile.removeProjectForHost(rig.profile.getRepo('to')!)

    expect(placesOf(await physicalReload(rig))).toEqual(IN_FROM)
  })

  it('ends in one workspace when two tabs were left and the one it was going to is gone', async () => {
    const rig = await chatRig({ record: 'to', tabs: { from: TAB, third: OTHER_TAB } })
    rig.profile.removeProjectForHost(rig.profile.getRepo('to')!)

    expect(placesOf(await physicalReload(rig))).toEqual(IN_FROM)
  })

  it.each(['one this build cannot read', 'in a read-only store'])(
    'closes no tab of a chat whose record is %s',
    async (kind) => {
      const seeded = await chatRig({ record: 'to', tabs: { from: OTHER_TAB, to: TAB } })
      if (kind === 'one this build cannot read') {
        await withTestAgentSessionDatabase(root, (db) =>
          db.exec(
            "UPDATE agent_session_records SET record_json = json_set(record_json, '$.lease.minimumNextFence', -1)"
          )
        )
      }
      const rig = await physicalReload(seeded, { restore: false })
      if (kind === 'in a read-only store') {
        vi.spyOn(rig.store, 'readOnly', 'get').mockReturnValue(true)
      }
      await rig.runtime.parts.chats.restoreStructuredAgentSessionTabs()

      expect(placesOf(rig).record).toBe('to')
      expect(placesOf(rig).tabs).toEqual(['from', 'to'])
    }
  )

  it('keeps a second move that lands while the first is failing', async () => {
    const rig = await chatRig()
    let second: ReturnType<typeof move> | undefined
    vi.spyOn(rig.profile, 'applyLayoutCommand').mockImplementationOnce(async () => {
      second = move(rig)
      throw new Error('disk full')
    })
    await expect(move(rig)).rejects.toThrow('disk full')
    expect(await second).toMatchObject({ ok: true })

    expect(placesOf(rig)).toEqual(IN_TO)
  })
})

it('keeps a tab opened during a restart whose chat has no record yet, and drops an old one', async () => {
  const tabsIn = (rig: AuthorityRig) =>
    rig.profile.getWorkspaceSession('local').unifiedTabs?.[at('from')]?.map((tab) => tab.entityId)
  const open = (rig: AuthorityRig, sessionId: string) =>
    rig.runtime.parts.layout.applyLayoutCommand({
      type: 'openAgentSessionTab',
      workspace: at('from'),
      sessionId,
      agent: 'codex',
      tabId: structuredAgentSessionTabId(sessionId)
    })
  const seeded = await chatRig()
  expect(await open(seeded, 'chat-never-created')).toMatchObject({ ok: true })
  const rig = await physicalReload(seeded, { restore: false })
  expect(await open(rig, 'chat-being-created')).toMatchObject({ ok: true })

  await rig.runtime.parts.chats.restoreStructuredAgentSessionTabs()

  expect(tabsIn(rig)).toEqual([CHAT, 'chat-being-created'])
})
