import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import type { Automation, AutomationBotTarget } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { botSidebarListedChats } from '#shared/bots/sidebar/bot-sidebar-chat-groups'
import { createBotAutomationDispatcher } from '../../automations/bot-automation-launch'
import { createAutomationLaunchGate } from '../../automations/launch/automation-launch-gate'
import { physicalReload } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { runtimeBotAutomationSessions } from './bot-automation-sessions'
import { O, rig, settleTeammateRig, TEAMMATE } from '../team-share/teammate-tabs.test-support'

type Rig = Awaited<ReturnType<typeof rig>>

const Tree = z.looseObject({ chats: z.array(z.custom<BotChatTreeChat>()) })
const NEW_CHAT = { runsIn: 'new', resultsTo: 'none', showRunChat: true } as const

afterEach(settleTeammateRig)

/** Runs one automation through the real chat host; answers the run's own chat. */
async function runOnce(
  r: Rig,
  target: Omit<AutomationBotTarget, 'botId'>,
  isOpen: () => boolean = () => true
): Promise<string | null> {
  const bot = r.runtime.bots.list().find((entry) => entry.id === TEAMMATE.botId)!
  const dispatch = createBotAutomationDispatcher(
    runtimeBotAutomationSessions(r.runtime),
    {
      watch: async () => ({ next: () => new Promise(() => {}), dispose: () => {} }),
      deliver: async () => ({ status: 'completed', outputSnapshot: null }),
      couldNotStart: () => {}
    },
    undefined,
    () => BOT_WORK_CHOICE_DEFAULTS
  )
  const launch = await dispatch({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run reads only these fields.
    automation: {
      id: 'a-1',
      name: 'Daily report',
      prompt: 'Write the report.',
      enabled: true,
      bot: { botId: bot.id, ...target }
    } as Automation,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run reads only these fields.
    run: { id: 'r-1', trigger: 'scheduled', title: 'Daily report' } as AutomationRun,
    target: { ok: true, cwd: '/', bot, workspaceId: r.home, runsIn: target.runsIn },
    gate: createAutomationLaunchGate(isOpen)
  })
  await chatTabCommandsSettled()
  return launch.chatSessionId ?? null
}

/** The chats the owner's sidebar lists under the bot. */
async function listed(r: Rig): Promise<string[]> {
  const tree = Tree.parse(await r.call('owner-desk', 'bots.chatTree', { botId: TEAMMATE.botId }))
  return botSidebarListedChats(tree.chats).map((chat) => chat.chatId)
}

it('lists the run under its bot without focus, through a restart, until its tab is closed', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  const { activeTabId } = await r.list('owner-desk')

  const run = await runOnce(r, NEW_CHAT)
  expect(await listed(r)).toContain(run)
  expect((await r.list('owner-desk')).activeTabId).toBe(activeTabId)
  expect(r.mine().chats).toEqual([])

  const fresh = await rig({ opened: await physicalReload(r) })
  expect(await listed(fresh)).toContain(run)

  const tab = (await fresh.list('owner-desk')).tabs.find((entry) => entry.sessionId === run)!
  await fresh.call('owner-desk', 'session.tabs.close', {
    worktree: `id:${fresh.workspace}`,
    tabId: tab.id,
    reason: 'user'
  })
  await chatTabCommandsSettled()
  expect(await listed(fresh)).not.toContain(run)
})

it('lists no run sent nowhere, and none withdrawn before it opened', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  const before = await listed(r)

  expect(await runOnce(r, { runsIn: 'new', resultsTo: 'none' })).not.toBeNull()
  await expect(runOnce(r, NEW_CHAT, () => false)).rejects.toThrow()
  await chatTabCommandsSettled()
  expect(await listed(r)).toEqual(before)
})
