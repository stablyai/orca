// A windowless host has no desktop to record which tab is shown, so the runtime must.
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { rig, settleTeammateRig } from '../../../bots/team-share/teammate-tabs.test-support'
import {
  openTerminal,
  startTerminalsOnTheHost
} from '../../../bots/team-share/teammate-terminals.test-support'
import { publishHeadlessRuntimeGraph } from '../../session-graph/headless-runtime-graph'
import { chatTabCommandsSettled } from '../../terminal/layout/session-layout-apply.test-fixture'

afterEach(settleTeammateRig)

it("saves a headless host's chat pick, and on closing it the tab the desktop would show", async () => {
  const r = await rig()
  publishHeadlessRuntimeGraph(r.runtime)
  startTerminalsOnTheHost(r)
  const worktree = `id:${r.workspace}`
  const terminalRow = (await openTerminal(r, 'owner-desk')).id
  const lastTerminal = terminalRow.split('::')[0]
  const chats: string[] = []
  for (let index = 0; index < 3; index += 1) {
    chats.push(await r.create('owner-desk', worktree))
    await chatTabCommandsSettled()
  }
  const [, shown, rightNeighbour] = z.tuple([z.string(), z.string(), z.string()]).parse(chats)
  const selection = async () => {
    await chatTabCommandsSettled()
    return {
      listed: (await r.runtime.listMobileSessionTabs(r.workspace)).activeTabId,
      saved: r.profile.getWorkspaceSession('local').tabGroups?.[r.workspace]?.[0]?.activeTabId,
      lastTerminal: r.profile.getWorkspaceSession('local').activeTabIdByWorktree?.[r.workspace]
    }
  }

  await r.call('owner-desk', 'session.tabs.activate', {
    worktree,
    tabId: terminalRow,
    navigation: 'host'
  })
  await r.call('owner-desk', 'session.tabs.activate', {
    worktree,
    tabId: `agent-session:${shown}`,
    navigation: 'host'
  })
  expect(await selection()).toEqual({
    listed: `agent-session:${shown}`,
    saved: structuredAgentSessionTabId(shown),
    lastTerminal
  })

  await r.call('owner-desk', 'agentSession.close', { sessionId: shown })
  expect(await selection()).toEqual({
    listed: `agent-session:${rightNeighbour}`,
    saved: structuredAgentSessionTabId(rightNeighbour),
    lastTerminal
  })
})
