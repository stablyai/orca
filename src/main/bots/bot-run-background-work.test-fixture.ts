import {
  deliverBotRunResult,
  type BotRunDeliveryDependencies,
  type BotRunResult
} from './bot-run-results'

export const NOW = 1_750_000_000_000

export const assistantText = (uuid: string, text: string) => ({
  type: 'assistant',
  uuid,
  message: { role: 'assistant', content: [{ type: 'text', text }] }
})

export const bgToolUse = (
  uuid: string,
  id: string,
  name: 'Agent' | 'Bash',
  input: Record<string, unknown>
) => ({
  type: 'assistant',
  uuid,
  message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }
})

export const taskStarted = (
  taskId: string,
  toolUseId: string,
  taskType: 'local_agent' | 'local_bash'
) => ({
  type: 'system',
  subtype: 'task_started',
  task_id: taskId,
  tool_use_id: toolUseId,
  task_type: taskType,
  is_backgrounded: true,
  description: taskId,
  uuid: `ts-${taskId}`
})

export const taskNotif = (uuid: string, taskId: string, toolUseId: string, summary = 'Done') => ({
  type: 'system',
  subtype: 'task_notification',
  task_id: taskId,
  tool_use_id: toolUseId,
  status: 'completed',
  summary,
  uuid
})

export const successResult = (uuid: string) => ({
  type: 'result',
  subtype: 'success',
  uuid,
  result: ''
})

export function makeDeliveryDeps() {
  const posted: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements every delivery method called for channel posts
  const deps = {
    sendToChat: async (_bot: unknown, _home: unknown, text: string) => {
      posted.push(text)
    },
    noteToChat: async () => {},
    homeOf: () => 'owner',
    postAsBot: async (_bot: unknown, body: { text: string }) => {
      posted.push(body.text)
      return { ok: true as const, value: {} }
    },
    cloudSignedOut: () => false,
    noteToRun: async () => {},
    replyInThread: async () => ({ ok: true as const, value: {} }),
    turnForOf: async () => 'owner' as const,
    notify: () => {}
  } as unknown as BotRunDeliveryDependencies
  const deliver = (ended: BotRunResult['ended']) =>
    deliverBotRunResult(deps, {
      automation: { id: 'auto-1', name: 'Weekly check', dtstart: NOW },
      run: { id: 'run-1', trigger: 'scheduled', createdAt: NOW },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverBotRunResult reads only id, name, agent, folderWorkspaceId, and notifications on bot
      bot: {
        id: 'bot-1',
        name: 'Helper',
        agent: 'claude',
        folderWorkspaceId: 'folder-1',
        notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true }
      } as BotRunResult['bot'],
      target: { runsIn: 'new', resultsTo: { channel: 'C0EXAMPLE' }, letBotReact: false },
      sessionId: 'chat-example-1',
      ended
    })
  return { posted, deliver }
}
