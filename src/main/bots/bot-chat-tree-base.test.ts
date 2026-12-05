import { expect, it } from 'vitest'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botChatInputsKey, type BotChatInputs } from './bot-chat-tree-base'
import { makeTestBot } from './bot.test-fixture'

function makeRun(
  id: string,
  session: Partial<Pick<AutomationRun, 'chatSessionId' | 'terminalPaneKey'>> = {}
): AutomationRun {
  return {
    id,
    automationId: 'auto-1',
    title: 'Run',
    scheduledFor: 1_000,
    status: 'skipped_precheck',
    trigger: 'scheduled',
    workspaceId: null,
    sessionKind: 'chat',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 1_000,
    dispatchedAt: null,
    createdAt: 1_000,
    ...session
  }
}

it('keys a bot chat base on the runs that have a chat or a pane, and on no other run', () => {
  const bot = makeTestBot({ id: 'bot-1' })
  const keyOf = (runs: AutomationRun[]): string => {
    const inputs: BotChatInputs = {
      bot,
      workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
      links: [],
      automationById: new Map(),
      runs
    }
    return botChatInputsKey(inputs)
  }
  const skipped = [makeRun('run-skip-1'), makeRun('run-skip-2')]

  expect(keyOf(skipped)).toBe(keyOf([]))
  expect(keyOf([...skipped, makeRun('run-chat-1', { chatSessionId: 'session-1' })])).not.toBe(
    keyOf([])
  )
  expect(keyOf([...skipped, makeRun('run-pane-1', { terminalPaneKey: 'tab-1:leaf-1' })])).not.toBe(
    keyOf([])
  )
  // A skipped run that later gets a chat must rebuild the base.
  expect(keyOf([makeRun('run-skip-1', { chatSessionId: 'session-1' })])).not.toBe(keyOf(skipped))
})
