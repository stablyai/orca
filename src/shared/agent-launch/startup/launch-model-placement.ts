import { agentArgTerminatorIndex } from '../../agent-session/options/launch/agent-session-option-agent-args'
import { findSessionModelArgs } from './agent-resume-argv'
import type { TuiAgent } from '../catalog/tui-agent'

/** Options go before the agent's own `--`, after which it reads every word as a positional. */
export function insertBeforeTerminator(
  agent: TuiAgent,
  tokens: readonly string[],
  inserted: readonly string[]
): string[] {
  const terminator = agentArgTerminatorIndex(agent, tokens)
  return [...tokens.slice(0, terminator), ...inserted, ...tokens.slice(terminator)]
}

/** The launch's model and the resume words with it placed, which a pane restart resumes with; null when the
 *  resume already names a model or the launch chose none. */
export function placeLaunchModel(
  agent: TuiAgent,
  launchArgs: readonly string[],
  resumeTokens: readonly string[]
): { model: string[]; placed: string[] } | null {
  const model = agent === 'antigravity' ? [] : findSessionModelArgs(launchArgs, true)
  return model.length > 0 && !findSessionModelArgs(resumeTokens, true).length
    ? { model, placed: insertBeforeTerminator(agent, resumeTokens, model) }
    : null
}
