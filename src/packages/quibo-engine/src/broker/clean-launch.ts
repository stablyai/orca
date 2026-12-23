import { join } from 'node:path'
import { z } from 'zod'
import { EngineError, type EngineContext } from '../contracts'
import type { RunWorkspace } from '../runner/orca/workspace-dependencies'
import type { Broker } from './index'
import { hashSessionToken, newSessionToken } from './session-token'

const HOOKS = join(__dirname, '../../hooks')
const SCRIPTS = {
  posix: join(HOOKS, 'clean-agent-env.sh'),
  powershell: join(HOOKS, 'clean-agent-env.ps1')
}

const GITHUB_RULE =
  'You have no GitHub sign-in. These work through Quibo, for your own branch and its pull request ' +
  'only: `gh pr create`, `gh pr view`, `gh pr edit`, `gh pr comment`, `gh pr checks`, ' +
  '`gh issue view <number>`, and `gh push` instead of `git push`.'

const launchedSchema = z.object({
  handle: z.string(),
  paneKey: z.string().optional(),
  worktreeId: z.string(),
  prompt: z.object({ outcome: z.string() })
})

/** Starts the agent without this computer's credentials; null while the switch is off. */
export async function cleanLaunch(
  context: Pick<EngineContext, 'config'> & { broker?: Broker },
  who: string,
  repository: string | null,
  {
    workspace,
    agent,
    prompt
  }: {
    workspace: Pick<RunWorkspace, 'selector' | 'path' | 'branch'>
    agent: string
    prompt: string
  }
) {
  const { broker, config } = context
  if (!broker || !(await broker.isOn())) {
    return null
  }
  const token = newSessionToken()
  const host = config.host.includes(':') ? `[${config.host}]` : config.host
  const scope = { who, repository, workspacePath: workspace.path, branch: workspace.branch }
  const answer = await broker.run(scope, {
    kind: 'launch',
    worktreeId: workspace.selector,
    agent,
    prompt: repository ? `${prompt}\n\n${GITHUB_RULE}` : prompt,
    env: {
      QUIBO_BROKER_URL: `http://${host}:${config.port}/broker`,
      QUIBO_SESSION_TOKEN: token,
      QUIBO_CLEAN_HOOKS: HOOKS,
      QUIBO_NODE: process.execPath
    },
    scripts: SCRIPTS
  })
  if (!answer.ok) {
    throw new EngineError('invalid', answer.output)
  }
  const {
    handle,
    paneKey,
    worktreeId,
    prompt: delivered
  } = launchedSchema.parse(JSON.parse(answer.output))
  return {
    launched: { outcome: { handle, paneKey }, worktreeId, prompt: delivered },
    broker: { tokenHash: hashSessionToken(token), repository }
  }
}
