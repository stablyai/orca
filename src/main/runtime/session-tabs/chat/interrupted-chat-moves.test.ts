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
import { seedTestAgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store-persistence.test-fixture'
import { withChatTabChanges } from './agent-session-tab-layout'

const TAB = structuredAgentSessionTabId(CHAT)
const REPOS = ['from', 'to'] as const
type Repo = (typeof REPOS)[number]
const at = (repo: Repo) => `${repo}::${join(root, repo)}`
const stopped = () => new Promise<never>(() => {})

/** Folder projects, with one chat whose record and tab each start in the workspace named. */
async function chatRig(
  place: { record: Repo; tabs: readonly Repo[] } = {
    record: 'from',
    tabs: ['from']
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
  const saved = place.tabs.reduce(
    (session, tab) =>
      withChatTabChanges('local', session, at(tab), [
        { open: { sessionId: CHAT, agent: 'codex', tabId: TAB } }
      ]) ?? session,
    getDefaultWorkspaceSession()
  )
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
    const rig = await chatRig({ record: 'to', tabs: ['from'] })
    vi.spyOn(rig.profile, 'applyLayoutCommand').mockRejectedValue(new Error('disk full'))
    await expect(move(rig)).rejects.toThrow('disk full')

    expect(placesOf(rig).record).toBe('to')
  })

  it('closes the tab left behind when an older Orca opened a second one', async () => {
    const rig = await chatRig({ record: 'to', tabs: ['from', 'to'] })

    expect(placesOf(await physicalReload(rig))).toEqual(IN_TO)
  })

  it('stays with its tab when the workspace it was going to is gone', async () => {
    const rig = await chatRig({ record: 'to', tabs: ['from'] })
    rig.profile.removeProjectForHost(rig.profile.getRepo('to')!)

    expect(placesOf(await physicalReload(rig))).toEqual(IN_FROM)
  })

  it('keeps a second move that lands while the first is failing', async () => {
    const rig = await chatRig()
    let second: ReturnType<typeof move> | undefined
    vi.spyOn(rig.profile, 'applyLayoutCommand').mockImplementationOnce(async () => {
      second = move(rig)
      await new Promise((resolve) => setTimeout(resolve, 100))
      throw new Error('disk full')
    })
    await expect(move(rig)).rejects.toThrow('disk full')
    expect(await second).toMatchObject({ ok: true })

    expect(placesOf(rig)).toEqual(IN_TO)
  })
})
