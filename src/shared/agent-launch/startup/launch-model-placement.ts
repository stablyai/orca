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

// What a recipe's schemas accept (workspace-session-sleeping-agents.ts); the model is optional, the rest is not.
const MAX_MODEL_ARGS = 4096
const MAX_PLACED = 32 * 1024

export type LaunchModelRecipe = {
  launchModelArgs: string
  launchModelCommand: string
  launchModelAgentArgs: string
}

/** What a pane restart resumes with to keep the launch's model: the resume command and the recorded args, each
 *  with the model in the same place, so a resume can still take the launch's permission flag out of both. Null
 *  when the resume already names a model, the launch chose none, or a value would not fit a recipe. */
export function launchModelRecipe(input: {
  agent: TuiAgent
  launchArgs: readonly string[]
  resumeTokens: readonly string[]
  render: (tokens: readonly string[]) => string
  withArgs: (suffix: string) => string
  /** The caller's own args text, which the recipe keeps when the launch records no rendered args. */
  rawArgs: { text: string; tokens: readonly string[]; spans: readonly { start: number }[] } | null
}): LaunchModelRecipe | null {
  const { agent, resumeTokens, render, rawArgs } = input
  const model = agent === 'antigravity' ? [] : findSessionModelArgs(input.launchArgs, true)
  // Only the agent's options can name a model; after its `--` a `-m` is a positional.
  const options = resumeTokens.slice(0, agentArgTerminatorIndex(agent, resumeTokens))
  if (!model.length || findSessionModelArgs(options, true).length) {
    return null
  }
  const modelText = render(model)
  const placed = insertBeforeTerminator(agent, resumeTokens, model)
  let placedArgs = render(placed)
  if (rawArgs) {
    const at = rawArgs.spans[agentArgTerminatorIndex(agent, rawArgs.tokens)]?.start
    placedArgs =
      at === undefined
        ? [rawArgs.text, modelText].filter(Boolean).join(' ')
        : `${rawArgs.text.slice(0, at)}${modelText} ${rawArgs.text.slice(at)}`
  }
  const recipe = {
    launchModelArgs: modelText,
    launchModelCommand: input.withArgs(render(placed)),
    launchModelAgentArgs: placedArgs
  }
  return recipe.launchModelArgs.length <= MAX_MODEL_ARGS &&
    recipe.launchModelCommand.length <= MAX_PLACED &&
    recipe.launchModelAgentArgs.length <= MAX_PLACED
    ? recipe
    : null
}
