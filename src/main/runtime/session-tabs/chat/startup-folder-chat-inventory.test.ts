import { expect, it, onTestFailed, onTestFinished, vi } from 'vitest'
import { seedRecordedWslMove } from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import {
  B,
  C,
  authorityProfile,
  openAuthorityRuntime,
  physicalReload,
  root,
  savedIds
} from '../../agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { loadBotSubsystems } from '../../construction/bot-subsystems-slot'
import { loadOrchestrationDbClass } from '../../orchestration/db/orchestration-db-class'
import { SESSION_TAB_METHODS } from '../../rpc/methods/session-tabs/session-tabs'
import { publishHeadlessRuntimeGraph } from '../../session-graph/headless-runtime-graph'

it.each(['removed', 'retained', 'moved'])(
  'restores only eligible indexed chats in legacy mobile inventory after a folder is %s',
  async (state) => {
    let stage = 'seed profile'
    onTestFailed(() => console.error('Folder inventory stage', stage))
    vi.stubEnv('ORCA_USER_DATA_PATH', root)
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    await Promise.all([loadBotSubsystems(), loadOrchestrationDbClass()])
    const visible = [B, C]
    const background = 'chat-background-0005'
    const records = [...visible, background, 'chat-hidden-0006']
    const location = {
      executionHostId: 'local',
      wslDistro: null,
      workspaceKind: 'folder',
      workspaceId: 'replaced-by-fixture'
    } as const
    const first = await openAuthorityRuntime(
      await authorityProfile(visible, {
        visible,
        records,
        recordFields: Object.fromEntries(records.map((id) => [id, { location }]))
      })
    )
    await first.store.setSessionTabVisibility(background, false, undefined, { background: true })
    const { folderId, workspace } = first
    // Model a committed folder removal whose detached chat hides never reached the journal.
    if (state !== 'retained') {
      expect(first.profile.removeFolderWorkspace(folderId)).toBe(true)
    }
    stage = 'reopen profile'
    const fresh = await physicalReload(first, { restore: false })
    const { runtime, store } = fresh
    expect(Boolean(fresh.profile.getFolderWorkspace(folderId))).toBe(state === 'retained')
    const move =
      state === 'moved'
        ? await seedRecordedWslMove({
            kind: 'folder',
            id: folderId,
            displayName: 'Notes',
            path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\notes',
            distro: 'Ubuntu'
          })
        : undefined
    if (move) {
      onTestFinished(move.cleanup)
    }
    stage = 'publish headless graph'
    publishHeadlessRuntimeGraph(runtime)
    expect(runtime['getAuthoritativeSessionTabsInventoryEpoch']()).not.toBeNull()
    const listAll = SESSION_TAB_METHODS.find((method) => method.name === 'session.tabs.listAll')
    if (!listAll) {
      throw new Error('session.tabs.listAll not found')
    }
    stage = 'restore and list owner tabs'
    const reply = await listAll.handler(undefined, {
      runtime,
      clientKind: 'mobile',
      pairedDeviceId: 'owner-phone'
    })
    stage = 'check inventory and stored conversations'
    const expected = state === 'removed' ? [] : visible
    const raw = runtime.mobileSessionTabsByWorktree.get(workspace)
    const frame = reply.snapshots.find((snapshot) => snapshot.worktree === workspace)
    for (const snapshot of [raw, frame]) {
      expect(
        snapshot?.tabs
          .flatMap((tab) => (tab.type === 'agent-session' ? [tab.sessionId] : []))
          .sort() ?? []
      ).toEqual(expected)
    }
    expect(savedIds(fresh).sort()).toEqual(state === 'retained' ? visible : [])
    expect(store.listVisibleSessionIds().sort()).toEqual(visible)
    expect(store.isSessionInBackground(background)).toBe(true)
    for (const id of records) {
      expect(store.getConversation(id)?.location.workspaceId).toBe(workspace)
    }
  }
)
