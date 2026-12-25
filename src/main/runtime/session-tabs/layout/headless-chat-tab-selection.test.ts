// A windowless host has no desktop to record which tab is shown, so the runtime must.
import { WorktreeTerminalLeases } from '../../terminal/stop/worktree-terminal-leases'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import {
  rig,
  settleTeammateRig,
  TEAMMATE
} from '../../../bots/team-share/teammate-tabs.test-support'
import {
  openTerminal,
  startTerminalsOnTheHost
} from '../../../bots/team-share/teammate-terminals.test-support'
import { publishHeadlessRuntimeGraph } from '../../session-graph/headless-runtime-graph'
import { chatTabCommandsSettled } from '../../terminal/layout/session-layout-apply.test-fixture'

afterEach(settleTeammateRig)

/** A windowless host with one terminal and three chats, the terminal the host's pick. */
async function headlessHost({ mainOwnsLayout = true } = {}) {
  const r = await rig()
  if (mainOwnsLayout) {
    publishHeadlessRuntimeGraph(r.runtime)
  }
  startTerminalsOnTheHost(r)
  const worktree = `id:${r.workspace}`
  const terminalRow = (await openTerminal(r, 'owner-desk')).id
  const chats: string[] = []
  for (let index = 0; index < 3; index += 1) {
    chats.push(await r.create('owner-desk', worktree))
    await chatTabCommandsSettled()
  }
  const [a, b, c] = z.tuple([z.string(), z.string(), z.string()]).parse(chats)
  const pick = (tabId: string) =>
    r.call('owner-desk', 'session.tabs.activate', { worktree, tabId, navigation: 'host' })
  const list = r.runtime.listMobileSessionTabs.bind(r.runtime)
  const listing = vi.spyOn(r.runtime, 'listMobileSessionTabs')
  /** Holds the next activation in its first wait, as a slow tab listing does. */
  const holdNext = (tabId: string) => {
    const reached = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    listing.mockImplementationOnce(async (...args) => {
      reached.resolve()
      await gate.promise
      return list(...args)
    })
    const done = pick(tabId)
    return {
      reached: reached.promise,
      finish: async () => {
        gate.resolve()
        await done
      }
    }
  }
  const selection = async () => {
    await chatTabCommandsSettled()
    const session = r.profile.getWorkspaceSession('local')
    const groups = session.tabGroups?.[r.workspace]
    const active = session.activeGroupIdByWorktree?.[r.workspace]
    return {
      listed: (await list(r.workspace)).activeTabId,
      saved: (groups?.find((group) => group.id === active) ?? groups?.[0])?.activeTabId,
      lastTerminal: session.activeTabIdByWorktree?.[r.workspace]
    }
  }
  await pick(terminalRow)
  const terminal = terminalRow.split('::')[0]
  const chat = (sessionId: string) => ({
    listed: `agent-session:${sessionId}`,
    saved: structuredAgentSessionTabId(sessionId),
    lastTerminal: terminal
  })
  const onTerminal = { listed: terminalRow, saved: terminal, lastTerminal: terminal }
  return { r, worktree, a, b, c, pick, holdNext, list, selection, chat, terminalRow, onTerminal }
}

it("saves a headless host's chat pick, and on closing it the tab the desktop would show", async () => {
  const host = await headlessHost()
  await host.pick(`agent-session:${host.b}`)
  expect(await host.selection()).toEqual(host.chat(host.b))

  await host.r.call('owner-desk', 'agentSession.close', { sessionId: host.b })
  expect(await host.selection()).toEqual(host.onTerminal)
})

it('closes back to the pick shown before, not the neighbour', async () => {
  const host = await headlessHost()
  for (const sessionId of [host.c, host.a, host.b]) {
    await host.pick(`agent-session:${sessionId}`)
  }

  await host.r.call('owner-desk', 'agentSession.close', { sessionId: host.b })
  expect(await host.selection()).toEqual(host.chat(host.a))
})

it('ranks host picks by arrival, not by which listing finished first', async () => {
  const host = await headlessHost()
  const earlier = host.holdNext(`agent-session:${host.a}`)
  await earlier.reached
  const later = host.holdNext(`agent-session:${host.b}`)
  await later.reached
  await earlier.finish()
  await later.finish()
  expect(await host.selection()).toEqual(host.chat(host.b))

  const overtaken = host.holdNext(`agent-session:${host.c}`)
  await overtaken.reached
  await host.pick(host.terminalRow)
  await overtaken.finish()
  expect(await host.selection()).toEqual(host.onTerminal)
})

it('drops a pending pick when the shown tab moved away and back meanwhile', async () => {
  const host = await headlessHost()
  const pending = host.holdNext(`agent-session:${host.a}`)
  await pending.reached
  const made = z.object({ tab: z.object({ parentTabId: z.string(), leafId: z.string() }) }).parse(
    await host.r.call('owner-desk', 'session.tabs.createTerminal', {
      worktree: host.worktree,
      activate: true,
      navigation: 'host'
    })
  )
  await host.r.call('owner-desk', 'session.tabs.close', {
    worktree: host.worktree,
    tabId: `${made.tab.parentTabId}::${made.tab.leafId}`,
    reason: 'user'
  })
  await chatTabCommandsSettled()
  await pending.finish()
  const { listed, saved } = await host.selection()
  expect(listed).toBe(host.terminalRow)
  expect(saved).not.toBe(host.chat(host.a).saved)

  await host.pick(`agent-session:${host.a}`)
  expect((await host.selection()).saved).toBe(host.chat(host.a).saved)
})

it('drops a pending terminal pick when the host showed another tab meanwhile', async () => {
  const host = await headlessHost()
  await host.pick(`agent-session:${host.a}`)
  const pending = host.holdNext(host.terminalRow)
  await pending.reached
  const made = z.object({ tab: z.object({ parentTabId: z.string(), leafId: z.string() }) }).parse(
    await host.r.call('owner-desk', 'session.tabs.createTerminal', {
      worktree: host.worktree,
      activate: true,
      navigation: 'host'
    })
  )
  await pending.finish()
  const { listed, saved } = await host.selection()
  expect(listed).toBe(`${made.tab.parentTabId}::${made.tab.leafId}`)
  expect(saved).toBe(made.tab.parentTabId)
})

it('keeps a chat closed while a terminal pick waits out of the published tabs', async () => {
  const host = await headlessHost()
  await host.pick(`agent-session:${host.a}`)
  const publish = vi.spyOn(host.r.runtime, 'storeMobileSessionSnapshot')
  // The wait after the activation has read the tab list.
  vi.spyOn(WorktreeTerminalLeases.prototype, 'settleSleep').mockImplementationOnce(async () => {
    await host.r.call('owner-desk', 'session.tabs.close', {
      worktree: host.worktree,
      tabId: `agent-session:${host.b}`,
      reason: 'user'
    })
    await chatTabCommandsSettled()
    publish.mockClear()
  })
  await host.pick(host.terminalRow)
  const rows = publish.mock.calls.flatMap(([, next]) => next.tabs.map((tab) => tab.id))
  expect(rows).toContain(host.terminalRow)
  expect(rows).not.toContain(`agent-session:${host.b}`)
})

it("saves the owner's pick in a teammate's Home beside an open desktop window", async () => {
  const r = await rig({ firstOpen: true })
  publishHeadlessRuntimeGraph(r.runtime)
  startTerminalsOnTheHost(r)
  const worktree = `id:${r.home}`
  await r.list('mate-desk', worktree)
  const home = personWorkspaceKey({
    folderWorkspaceId: r.home.slice('folder:'.length),
    ...TEAMMATE
  })
  const first = await r.create('mate-desk', worktree)
  await r.create('mate-desk', worktree)
  await chatTabCommandsSettled()
  r.runtime.attachWindow(1)
  await r.runtime.syncWindowGraph(1, { tabs: [], leaves: [], mobileSessionTabs: [] })

  await r.call('owner-desk', 'session.tabs.activate', {
    worktree,
    tabId: `agent-session:${first}`,
    navigation: 'host',
    person: { accountId: TEAMMATE.accountId }
  })
  await chatTabCommandsSettled()
  const groups = r.profile.getWorkspaceSession(TEAMMATE_HOMES_SESSION_PARTITION).tabGroups?.[home]
  expect(groups?.map((group) => group.activeTabId)).toEqual([structuredAgentSessionTabId(first)])
})

it('leaves a focused terminal creation out of the saved pick history', async () => {
  const host = await headlessHost()
  await host.pick(`agent-session:${host.b}`)
  const made = z.object({ tab: z.object({ parentTabId: z.string() }) }).parse(
    await host.r.call('owner-desk', 'session.tabs.createTerminal', {
      worktree: host.worktree,
      activate: true,
      navigation: 'host'
    })
  )
  await chatTabCommandsSettled()
  const groups = host.r.profile.getWorkspaceSession('local').tabGroups?.[host.r.workspace]
  expect(groups?.[0]?.recentTabIds).toContain(structuredAgentSessionTabId(host.b))
  expect(groups?.[0]?.recentTabIds).not.toContain(made.tab.parentTabId)
})

it('keeps the earlier history when a terminal pick rebuilds the group', async () => {
  const host = await headlessHost({ mainOwnsLayout: false })
  for (const tabId of [`agent-session:${host.c}`, `agent-session:${host.a}`, host.terminalRow]) {
    await host.pick(tabId)
  }
  const [group] = (await host.list(host.r.workspace)).tabGroups ?? []
  expect(group?.recentTabIds?.slice(-3)).toEqual([
    expect.stringContaining(host.c),
    expect.stringContaining(host.a),
    host.terminalRow.split('::')[0]
  ])
})
