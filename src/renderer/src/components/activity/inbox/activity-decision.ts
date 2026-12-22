import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { parseAskFromStatus } from '../../../../../shared/native-chat/input/native-chat-ask'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../../../../shared/native-chat/input/questions/codex-async-question-input'
import { freshActivityLiveAgentState } from '../events/activity-event-state'

const questionTools = new Set([
  'AskUserQuestion',
  'ask_user_question',
  'askUserQuestion',
  'request_user_input',
  CODEX_ASYNC_QUESTION_TOOL
])

// Classification only affects the inbox, never authorization or delivery.
function needsDecision(question: string): boolean {
  const text = question.trim()
  if (/^(?:\[decision\]|\[决策\]|【决策】)\s*\S/i.test(text)) {
    return true
  }
  if (/无法继续|阻塞了|等待你确认|需要你决定|cannot proceed|blocked until/i.test(text)) {
    return true
  }
  const impact =
    /不可逆|覆盖现有|永久删除|生产环境|对外发布|费用|验收标准|irreversible|production deployment|permanently delete|incur charges/i
  const choice =
    /是否|确认|允许|选哪|要不要|可以吗|should (?:i|we)|do you (?:approve|want)|please confirm/i
  return impact.test(text) && choice.test(text)
}
export function readActivityDecision(entry: AgentStatusEntry, now: number) {
  if (
    entry.orchestration ||
    entry.resumeRetired ||
    entry.sessionBoundary ||
    entry.state !== 'waiting' ||
    !entry.toolName ||
    !questionTools.has(entry.toolName) ||
    !entry.interactivePrompt ||
    freshActivityLiveAgentState(entry, now) !== 'waiting'
  ) {
    return null
  }
  const prompt = parseAskFromStatus(entry.interactivePrompt, entry.toolName)
  if (!prompt?.questions.some(({ question }) => needsDecision(question))) {
    return null
  }
  return {
    questions: prompt.questions,
    version: JSON.stringify([
      entry.paneKey,
      entry.orcaSessionId,
      entry.turnStartedAt,
      entry.stateStartedAt,
      entry.toolName,
      entry.interactivePrompt
    ]),
    evidence: {
      toolName: entry.toolName,
      sessionId: entry.orcaSessionId ?? null,
      turnStartedAt: entry.turnStartedAt,
      stateStartedAt: entry.stateStartedAt,
      prompt: entry.interactivePrompt
    }
  }
}
