import {
  agentArgTerminatorIndex,
  agentRequiredValueOptions,
  insertBeforeAgentArgTerminator
} from '../../agent-session/options/launch/agent-session-option-agent-args'
import { findSessionModelArgs } from './agent-resume-argv'
import type { TuiAgent } from '../catalog/tui-agent'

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
  if (
    !model.length ||
    findSessionModelArgs(options, true, agentRequiredValueOptions(agent)).length
  ) {
    return null
  }
  const modelText = render(model)
  const placed = insertBeforeAgentArgTerminator(agent, resumeTokens, model)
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

/** The recipe a resume of this launch replays: its command, the args it rendered when they differ from the
 *  caller's own, and the launch model a pane restart puts back. */
export function resumeLaunchRecord(input: {
  agent: TuiAgent
  keptTokens: readonly string[]
  raw: { text: string; tokens: readonly string[]; spans: readonly { start: number }[] }
  resumeOptionArgs: readonly string[]
  replacesPermission: boolean
  launchArgs: readonly string[]
  render: (tokens: readonly string[]) => string
  withArgs: (suffix: string) => string
}): { agentCommand: string; agentArgs?: string } & Partial<LaunchModelRecipe> {
  const { agent, keptTokens, raw, resumeOptionArgs, render, withArgs } = input
  const resumeTokens = insertBeforeAgentArgTerminator(agent, keptTokens, resumeOptionArgs)
  const resumeArgs = render(resumeTokens)
  const recordsArgs =
    keptTokens.length !== raw.tokens.length ||
    keptTokens.some((token, index) => token !== raw.tokens[index]) ||
    input.replacesPermission ||
    resumeOptionArgs.length > 0
  // Most agents' resume leaves the model out; a pane restart puts it back from this record.
  const placedModel = launchModelRecipe({
    agent,
    launchArgs: input.launchArgs,
    resumeTokens,
    render,
    withArgs,
    rawArgs: recordsArgs ? null : raw
  })
  return {
    agentCommand: withArgs(resumeArgs),
    ...(recordsArgs ? { agentArgs: resumeArgs } : {}),
    ...placedModel
  }
}
