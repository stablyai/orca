// Verifies headless split layouts with a chat tab on one side survive Store persistence and host
// restarts (for both shared teammate workspaces and plain paired servers), and that old-format
// saved layouts written by older builds still load cleanly.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-operations'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { projectSessionTabs } from '../../../../shared/workspace-layout/old-client/old-client-session-tabs-projection'
import { loadWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  newSharedBotHostEntry,
  SharedBotHostStore
} from '../../../bots/shared-with-me/shared-bot-host-store'
import { SharedBotHosts } from '../../../bots/shared-with-me/shared-bot-hosts'
import { ownerWindowProbe } from '../../../bots/team-share/owner-window-probe.test-support'
import {
  O,
  rig,
  settleTeammateRig,
  TEAMMATE
} from '../../../bots/team-share/teammate-tabs.test-support'
import { startTerminalsOnTheHost } from '../../../bots/team-share/teammate-terminals.test-support'
import { physicalReload } from '../../agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { chatTabCommandsSettled } from '../../terminal/layout/session-layout-apply.test-fixture'

const tempDirs: string[] = []

afterEach(async () => {
  await settleTeammateRig()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5 })
  }
})

const Terminal = z.object({
  tab: z.looseObject({
    id: z.string(),
    parentTabId: z.string(),
    ptyId: z.string()
  })
})

const SplitSnapshot = z.looseObject({
  worktree: z.string(),
  tabGroups: z
    .array(
      z.looseObject({
        id: z.string(),
        activeTabId: z.string().nullable(),
        tabOrder: z.array(z.string())
      })
    )
    .optional(),
  tabGroupLayout: z.unknown().optional(),
  tabs: z.array(
    z.looseObject({ id: z.string(), type: z.string(), sessionId: z.string().optional() })
  )
})

describe('headless chat split save and host restart restore', () => {
  for (const moved of ['terminal', 'chat'] as const) {
    it(`keeps a teammate shared-workspace split with a chat on one side across a host restart (${moved} moved)`, async () => {
      const r = await rig({ firstOpen: true })
      startTerminalsOnTheHost(r)
      const K = personWorkspaceKey({
        folderWorkspaceId: r.home.slice('folder:'.length),
        ...TEAMMATE
      })
      const worktree = `id:${r.home}`

      // Owner has their own terminal in the Home; it must remain isolated and untouched.
      const ownersTerminal = Terminal.parse(
        await r.call('owner-desk', 'session.tabs.createTerminal', { worktree })
      ).tab
      await chatTabCommandsSettled()

      const probe = ownerWindowProbe(r.runtime, r.profile, r.home, {
        ownerPtyIds: [ownersTerminal.ptyId]
      })
      r.runtime['publishHeldWorktrees']()
      await chatTabCommandsSettled()
      probe.relays.length = 0

      let chatTabId: string
      let chatSessionId: string
      let termParentId: string
      try {
        // First list opens the teammate's Home chat in their own workspace; create a terminal too.
        await r.list('mate-desk', worktree)
        const term = Terminal.parse(
          await r.call('mate-desk', 'session.tabs.createTerminal', { worktree })
        ).tab
        termParentId = term.parentTabId
        await chatTabCommandsSettled()

        probe.relays.length = 0
        const beforeOwnerState = await probe.ownerState()
        const before = SplitSnapshot.parse(await r.list('mate-desk', worktree))
        const [initialGroup] = before.tabGroups ?? []
        const chatTab = before.tabs.find((tab) => tab.type === 'agent-session')
        expect(initialGroup).toBeDefined()
        expect(chatTab?.sessionId).toBeDefined()
        chatTabId = chatTab!.id
        chatSessionId = chatTab!.sessionId!

        await r.call('mate-desk', 'session.tabs.move', {
          worktree,
          kind: 'split',
          tabId: moved === 'terminal' ? term.id : chatTab!.id,
          targetGroupId: initialGroup!.id,
          splitDirection: moved === 'terminal' ? 'right' : 'left'
        })
        await chatTabCommandsSettled()

        // Saved teammate partition holds both groups with saved-row IDs and split layout.
        const saved = r.profile.getWorkspaceSession(TEAMMATE_HOMES_SESSION_PARTITION)
        const savedChatId = structuredAgentSessionTabId(chatSessionId)
        expect(saved.tabGroups?.[K]).toHaveLength(2)
        const savedChatGroup = saved.tabGroups?.[K]?.find((group) =>
          group.tabOrder.includes(savedChatId)
        )
        const savedTermGroup = saved.tabGroups?.[K]?.find((group) =>
          group.tabOrder.includes(termParentId)
        )
        expect(savedChatGroup?.tabOrder).toEqual([savedChatId])
        expect(savedTermGroup?.tabOrder).toEqual([termParentId])
        expect(saved.unifiedTabs?.[K]?.find((entry) => entry.id === savedChatId)?.groupId).toBe(
          savedChatGroup?.id
        )
        expect(saved.tabGroupLayouts?.[K]).toMatchObject({
          type: 'split',
          direction: 'horizontal'
        })

        // Owner's own workspace and window state are unaffected.
        expect(probe.relays).toEqual([])
        expect(await probe.ownerState()).toBe(beforeOwnerState)
      } finally {
        probe.close()
      }

      // Full host restart from disk: both groups, both tabs, and the split layout come back.
      const fresh = await rig({ opened: await physicalReload(r) })
      const afterRestart = SplitSnapshot.parse(await fresh.list('mate-desk', `id:${fresh.home}`))
      expect(afterRestart.worktree).toBe(fresh.home)
      expect(afterRestart.tabGroups).toHaveLength(2)
      expect(afterRestart.tabGroups?.map((group) => group.tabOrder).sort()).toEqual(
        [[chatTabId], [termParentId]].sort()
      )
      expect(afterRestart.tabGroupLayout).toMatchObject({
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf' },
        second: { type: 'leaf' }
      })
      expect(
        afterRestart.tabs.some((tab) => tab.type === 'agent-session' && tab.id === chatTabId)
      ).toBe(true)
      expect(afterRestart.tabs.some((tab) => tab.type === 'terminal')).toBe(true)

      // Owner's own workspace after restart still contains only the owner's terminal.
      const ownerAfter = SplitSnapshot.parse(await fresh.list('owner-desk', `id:${fresh.home}`))
      expect(ownerAfter.tabs.map((tab) => tab.id)).toEqual([ownersTerminal.id])
    })
  }

  it('keeps a plain paired-server split with a chat on one side across a host restart', async () => {
    const r = await rig()
    startTerminalsOnTheHost(r)
    const worktree = `id:${r.home}`

    // Windowless paired server: owner's Home chat (`agent-session:<id>` live, `structured-agent-session-<id>` saved)
    // and terminal live in the local partition.
    await r.runtime.publishStructuredAgentSessionTab({
      workspaceId: r.home,
      sessionId: O,
      agent: 'codex',
      activate: true,
      person: 'owner'
    })
    const term = Terminal.parse(
      await r.call('owner-desk', 'session.tabs.createTerminal', { worktree })
    ).tab
    await chatTabCommandsSettled()

    const before = SplitSnapshot.parse(await r.list('owner-desk', worktree))
    const [initialGroup] = before.tabGroups ?? []
    const chatTab = before.tabs.find((tab) => tab.type === 'agent-session' && tab.sessionId === O)
    expect(initialGroup).toBeDefined()
    expect(chatTab?.id).toBe(`agent-session:${O}`)

    await r.call('owner-desk', 'session.tabs.move', {
      worktree,
      kind: 'split',
      tabId: term.id,
      targetGroupId: initialGroup!.id,
      splitDirection: 'right'
    })
    await chatTabCommandsSettled()

    const saved = r.profile.getWorkspaceSession('local')
    const savedChatId = structuredAgentSessionTabId(O)
    expect(saved.tabGroups?.[r.home]).toHaveLength(2)
    expect(saved.tabGroups?.[r.home]?.some((group) => group.tabOrder.includes(savedChatId))).toBe(
      true
    )
    expect(saved.tabGroupLayouts?.[r.home]).toMatchObject({
      type: 'split',
      direction: 'horizontal'
    })

    const fresh = await rig({ opened: await physicalReload(r) })
    const afterRestart = SplitSnapshot.parse(await fresh.list('owner-desk', `id:${fresh.home}`))
    expect(afterRestart.tabGroups).toHaveLength(2)
    expect(afterRestart.tabGroups?.map((group) => group.tabOrder).sort()).toEqual(
      [[chatTab!.id], [term.parentTabId]].sort()
    )
    expect(afterRestart.tabGroupLayout).toMatchObject({
      type: 'split',
      direction: 'horizontal'
    })
    expect(
      afterRestart.tabs.some((tab) => tab.type === 'agent-session' && tab.sessionId === O)
    ).toBe(true)
    expect(afterRestart.tabs.some((tab) => tab.type === 'terminal')).toBe(true)
  })

  it('loads old-format saved layouts with legacy agent-session:<id> group references and stale groupIds', async () => {
    const r = await rig({ firstOpen: true })
    startTerminalsOnTheHost(r)
    const K = personWorkspaceKey({ folderWorkspaceId: r.home.slice('folder:'.length), ...TEAMMATE })
    const worktree = `id:${r.home}`

    await r.list('mate-desk', worktree)
    const term = Terminal.parse(
      await r.call('mate-desk', 'session.tabs.createTerminal', { worktree })
    ).tab
    await chatTabCommandsSettled()

    const live = SplitSnapshot.parse(await r.list('mate-desk', worktree))
    const chatTab = live.tabs.find((tab) => tab.type === 'agent-session')!
    const savedChatId = structuredAgentSessionTabId(chatTab.sessionId!)

    // Simulate a legacy on-disk layout written by an older build:
    // tabGroups referenced `agent-session:<id>`, and unifiedTabs still had the pre-split groupId.
    const baseSession = r.profile.getWorkspaceSession(TEAMMATE_HOMES_SESSION_PARTITION)
    const legacySession: WorkspaceSessionState = {
      ...baseSession,
      unifiedTabs: {
        ...baseSession.unifiedTabs,
        [K]: (baseSession.unifiedTabs?.[K] ?? []).map((entry) => ({
          ...entry,
          groupId: 'legacy-right'
        }))
      },
      tabGroups: {
        ...baseSession.tabGroups,
        [K]: [
          {
            id: 'legacy-left',
            worktreeId: K,
            activeTabId: chatTab.id,
            tabOrder: [chatTab.id],
            recentTabIds: [chatTab.id]
          },
          {
            id: 'legacy-right',
            worktreeId: K,
            activeTabId: term.parentTabId,
            tabOrder: [term.parentTabId]
          }
        ]
      },
      tabGroupLayouts: {
        ...baseSession.tabGroupLayouts,
        [K]: {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', groupId: 'legacy-left' },
          second: { type: 'leaf', groupId: 'legacy-right' },
          ratio: 0.5
        }
      },
      activeGroupIdByWorktree: {
        ...baseSession.activeGroupIdByWorktree,
        [K]: 'legacy-left'
      }
    }

    // 1. Direct layout load + projection preserves both split groups, active chat, and split layout.
    const loaded = loadWorkspaceLayout(
      TEAMMATE_HOMES_SESSION_PARTITION,
      legacySession,
      nameBasedLoadContext()
    )
    const workspace = loaded.layout.workspaces[K]
    expect(workspace?.groups).toEqual([
      { id: 'legacy-left', tabOrder: [savedChatId] },
      { id: 'legacy-right', tabOrder: [term.parentTabId] }
    ])
    expect(workspace?.groupLayout).toEqual({
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'legacy-left' },
      second: { type: 'leaf', groupId: 'legacy-right' },
      ratio: 0.5
    })
    const projected = projectSessionTabs(K, workspace!, loaded.desktopView, loaded.facts, false)
    expect(projected.tabGroups).toEqual([
      {
        id: 'legacy-left',
        activeTabId: chatTab.id,
        tabOrder: [chatTab.id],
        recentTabIds: [chatTab.id]
      },
      {
        id: 'legacy-right',
        activeTabId: term.parentTabId,
        tabOrder: [term.parentTabId],
        recentTabIds: []
      }
    ])
    expect(projected.tabGroupLayout).toEqual({
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'legacy-left' },
      second: { type: 'leaf', groupId: 'legacy-right' },
      ratio: 0.5
    })

    // Saving upgrades the legacy references to canonical saved row IDs.
    const upgraded = saveWorkspaceLayout(loaded)
    expect(upgraded.tabGroups?.[K]?.[0]?.tabOrder).toEqual([savedChatId])
    expect(upgraded.unifiedTabs?.[K]?.find((entry) => entry.id === savedChatId)?.groupId).toBe(
      'legacy-left'
    )

    // 2. Old-format layout where an older rebase already dropped the chat group still loads the chat.
    const singleGroupLegacy: WorkspaceSessionState = {
      ...baseSession,
      unifiedTabs: {
        ...baseSession.unifiedTabs,
        [K]: (baseSession.unifiedTabs?.[K] ?? []).map((entry) =>
          entry.id === savedChatId
            ? { ...entry, groupId: 'dropped-group' }
            : { ...entry, groupId: 'surviving-group' }
        )
      },
      tabGroups: {
        ...baseSession.tabGroups,
        [K]: [
          {
            id: 'surviving-group',
            worktreeId: K,
            activeTabId: term.parentTabId,
            tabOrder: [term.parentTabId]
          }
        ]
      },
      tabGroupLayouts: {
        ...baseSession.tabGroupLayouts,
        [K]: { type: 'leaf', groupId: 'surviving-group' }
      }
    }
    const collapsedLoaded = loadWorkspaceLayout(
      TEAMMATE_HOMES_SESSION_PARTITION,
      singleGroupLegacy,
      nameBasedLoadContext()
    )
    expect(collapsedLoaded.layout.workspaces[K]?.groups).toEqual([
      { id: 'surviving-group', tabOrder: [term.parentTabId, savedChatId] }
    ])
  })

  it('reads shared host environment IDs from disk when orca-environments.json is empty', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-shared-startup-'))
    tempDirs.push(dir)
    const entry = newSharedBotHostEntry({
      shareId: 'share-1',
      botId: 'agent-1',
      botName: 'Shared Workspace',
      ownerName: 'Owner'
    })
    writeFileSync(
      join(dir, 'orca-environments.json'),
      JSON.stringify({ version: 1, environments: [] })
    )
    const writer = new SharedBotHostStore(dir)
    writer.put(entry)
    await writer.flushed()

    expect(listEnvironments(dir)).toEqual([])
    const sharedHosts = new SharedBotHosts({
      userDataPath: dir,
      cloud: () => null,
      account: () => null,
      publish: () => {}
    })
    await sharedHosts.ready()
    expect(sharedHosts.state().hosts.map((host) => host.environmentId)).toEqual([
      entry.environmentId
    ])
  })
})
