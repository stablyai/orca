// One bot picture from a description, for `orca bot avatar set --describe`: the agent the picker last
// used if it is signed in, else the next signed-in one.
import {
  AVATAR_IMAGE_AGENTS,
  type AvatarImageAgent
} from '../../shared/avatar-generation/avatar-generation-contract'
import { avatarGenerationPrompt } from '../../shared/avatar-generation/avatar-generation-prompt'
import {
  prepareLocalCommitMessageAgentEnv,
  type CommitMessageAgentEnvironmentResolvers
} from '../text-generation/execution/commit-message-agent-environment'
import {
  probeAvatarGenerationCapability,
  type AvatarAgentEnv
} from './avatar-generation-capability'
import { runAvatarImageAgent } from './avatar-image-agent-run'

const AGENT_NAMES: Record<AvatarImageAgent, string> = {
  codex: 'Codex',
  grok: 'Grok',
  antigravity: 'Antigravity'
}

const NO_PROVIDER =
  'No image provider is signed in on the bot’s computer. Sign in to Codex, Grok or Antigravity there, or pass a picture with --file.'

/** The picker's and the CLI's agent env; never the default account when the selected one fails. */
export function avatarAgentEnv(
  agentEnvironment: () => CommitMessageAgentEnvironmentResolvers | undefined
): AvatarAgentEnv {
  return async (agent) => {
    const prepared = await prepareLocalCommitMessageAgentEnv(agent, agentEnvironment())
    return prepared.ok ? prepared.env : null
  }
}

export async function generateBotPicture(input: {
  description: string
  preferred: AvatarImageAgent | undefined
  agentEnvironment: CommitMessageAgentEnvironmentResolvers | undefined
  signal: AbortSignal
}): Promise<{ agent: AvatarImageAgent; image: Buffer }> {
  const envFor = avatarAgentEnv(() => input.agentEnvironment)
  const found = (await probeAvatarGenerationCapability(envFor)).agents
  const order = input.preferred
    ? [input.preferred, ...AVATAR_IMAGE_AGENTS.filter((agent) => agent !== input.preferred)]
    : AVATAR_IMAGE_AGENTS
  for (const agent of order) {
    const status = found.find((entry) => entry.agent === agent)?.status
    if (!status || status === 'signed-out') {
      continue
    }
    const env = await envFor(agent)
    if (env === null) {
      continue
    }
    if (
      agent === 'antigravity' &&
      (await (await import('./antigravity-avatar-sign-in')).antigravityAvatarSignIn(env)) ===
        'signed-out'
    ) {
      continue
    }
    const outcome = await runAvatarImageAgent({
      agent,
      prompt: avatarGenerationPrompt(input.description),
      env,
      signal: input.signal
    })
    // The run can still succeed when canceled while its image was being read.
    if (input.signal.aborted) {
      throw new Error('Picture generation was canceled.')
    }
    if (outcome.ok) {
      return { agent, image: Buffer.from(outcome.image.base64, 'base64') }
    }
    const name = AGENT_NAMES[agent]
    throw new Error(
      {
        unavailable: `${name} can't make images right now.`,
        'signed-out': `${name} is signed out. Sign in to it on the bot’s computer and try again.`,
        'usage-limit': `${name} has reached its usage limit.`,
        'no-image': `${name} made no picture. Try a different description.`,
        'timed-out': `${name} took too long to make the picture. Try again.`,
        canceled: 'Picture generation was canceled.',
        failed: `${name} failed to make the picture.`
      }[outcome.error]
    )
  }
  throw new Error(NO_PROVIDER)
}
