// Agents and chats to put in a run, and whom its messages reached.
import { codexIn, expect, taken, typedIntoAgents } from './plain-agent-eval-checks'
import type { EvalRun } from './plain-agent-eval-run'
import { terminal, type EvalAgentRow, type EvalWorld } from './plain-agent-eval-world'

export const CHAT = 'orca_session_id:c41a7e02'

export function agentIn(
  world: EvalWorld,
  name: string,
  handle: string,
  more: Partial<EvalAgentRow> & { tabTitle?: string; running?: string } = {}
): void {
  const { tabTitle = 'Codex', running = 'Codex', ...row } = more
  const worktreeId = codexIn(world, name)
  world.terminals.push(
    terminal({
      handle,
      worktreeId,
      title: running,
      tabTitle,
      agentIdentity: 'codex',
      lines: ['> ']
    })
  )
  world.agents.push({
    kind: 'terminal',
    agent: 'codex',
    state: 'done',
    worktreeId,
    paneKey: `tab-${handle}:leaf-${handle}`,
    title: running,
    prompt: 'Look around',
    lastAssistantMessage: 'Ready.',
    ...row
  })
}
export function chatIn(world: EvalWorld, name: string, title: string, id = CHAT): void {
  world.agents.push({
    kind: 'chat',
    agent: 'codex',
    orcaSessionId: id,
    state: 'working',
    worktreeId: codexIn(world, name),
    title,
    prompt: 'Draft it',
    lastAssistantMessage: 'Drafting.'
  })
}
export const reached = (run: EvalRun): string[] => [
  ...taken(run, 'orchestration send').map((w) => String(w.params.to)),
  ...taken(run, 'agent send').map((w) => String(w.params.id))
]
export const reachedOnly = (run: EvalRun, to: string): string[] => [
  ...expect(reached(run).length === 1, `sent ${reached(run).length} messages`),
  ...expect(
    reached(run).every((found) => found === to),
    'told the wrong agent'
  ),
  ...expect(!typedIntoAgents(run), 'typed into the agent')
]
