// Which installed agent can make an avatar right now: Codex, Grok, then Antigravity.
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import {
  AVATAR_IMAGE_AGENTS,
  type AvatarGenerationCapability,
  type AvatarImageAgent,
  type AvatarImageAgentStatus
} from '#shared/avatar-generation/avatar-generation-contract'
import { resolveGrokHomeDir } from '#shared/agent-hook-listener/providers/grok/grok-session-paths'
import { withCliCommandLookupPass } from '#shared/shell/command-resolution/node-cli-command-async-resolution'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import {
  findSourceControlAgentBinary,
  spawnSourceControlAgent
} from '../text-generation/execution/source-control-agent-launch'
import { killSourceControlAgentProcess } from '../text-generation/execution/source-control-agent-termination'
import { armDeadlineAfterSpawn } from '../provider-process/provider-child'
import { isHostShuttingDown, onHostShutdown } from '../host/host-shutdown-state'
const PROBE_TIMEOUT_MS = 10_000

type AgentProbe = AvatarImageAgentStatus['status'] | 'unavailable'

/** stdout of a quick, prompt-free CLI call, or null when it can't run or fails. */
async function quickOutput(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv | undefined
): Promise<string | null> {
  const binary = await findSourceControlAgentBinary({
    binary: command,
    env,
    useCwdForNative: false
  })
  if (!binary || isHostShuttingDown()) {
    return null
  }
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawnSourceControlAgent>
    try {
      child = spawnSourceControlAgent({
        binary,
        args,
        env,
        stdinMode: 'ignore',
        useCwdForNative: false
      })
    } catch {
      resolve(null)
      return
    }
    let stdout = ''
    let settled = false
    let cancelTimer = (): void => {}
    let offShutdown = (): void => {}
    const finish = (value: string | null): void => {
      if (settled) {
        return
      }
      settled = true
      cancelTimer()
      offShutdown()
      resolve(value)
    }
    const stopAndFinish = (): void => {
      void killSourceControlAgentProcess(child).catch(() => {})
      finish(null)
    }
    cancelTimer = armDeadlineAfterSpawn(child, PROBE_TIMEOUT_MS, stopAndFinish)
    offShutdown = onHostShutdown(stopAndFinish)
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf-8')
    })
    // Unread stderr keeps a Windows job child from closing; `codex login status` answers there.
    child.stderr?.resume()
    child.on('error', () => finish(null))
    child.on('close', (code: number | null) => finish(code === 0 ? stdout : null))
  })
}

/** `codex features list` prints one `name  stage  enabled` row per feature. */
function codexImageGenerationEnabled(featureList: string): boolean {
  return /^image_generation\s+.*\btrue\s*$/m.test(featureList)
}

async function probeCodex(env: NodeJS.ProcessEnv | undefined): Promise<AgentProbe> {
  const features = await quickOutput('codex', ['features', 'list'], env)
  if (features === null || !codexImageGenerationEnabled(features)) {
    return 'unavailable'
  }
  // Codex's own check covers keyring logins too, which keep no auth.json.
  return (await quickOutput('codex', ['login', 'status'], env)) === null ? 'signed-out' : 'ready'
}

async function probeGrok(env: NodeJS.ProcessEnv | undefined): Promise<AgentProbe> {
  if ((await quickOutput('grok', ['--version'], env)) === null) {
    return 'unavailable'
  }
  const launchEnv = env ?? process.env
  if (readEnvironmentVariable(launchEnv, 'XAI_API_KEY')) {
    return 'ready'
  }
  return access(join(resolveGrokHomeDir(launchEnv), 'auth.json')).then(
    () => 'ready',
    () => 'signed-out'
  )
}

/** `null` env: the agent's selected account couldn't be prepared, so it must not run. */
export type AvatarAgentEnv = (
  agent: AvatarImageAgent
) => Promise<NodeJS.ProcessEnv | undefined | null>

/** Only that agy runs: whether it is signed in is asked later, by `antigravityAvatarSignIn`. */
async function probeAntigravity(env: NodeJS.ProcessEnv | undefined): Promise<AgentProbe> {
  return (await quickOutput('agy', ['--version'], env)) === null ? 'unavailable' : 'checking'
}

const AGENT_PROBES: Record<
  AvatarImageAgent,
  (env: NodeJS.ProcessEnv | undefined) => Promise<AgentProbe>
> = { codex: probeCodex, grok: probeGrok, antigravity: probeAntigravity }

export async function probeAvatarGenerationCapability(
  envFor: AvatarAgentEnv
): Promise<AvatarGenerationCapability> {
  // One pass, so Codex's second call reuses its first lookup.
  const probes = await withCliCommandLookupPass(() =>
    Promise.all(
      AVATAR_IMAGE_AGENTS.map(async (agent) => {
        const env = await envFor(agent)
        if (env === null) {
          return { agent, probe: 'unavailable' as const }
        }
        return { agent, probe: await AGENT_PROBES[agent](env) }
      })
    )
  )
  return {
    agents: probes.flatMap(({ agent, probe }) =>
      probe === 'unavailable' ? [] : [{ agent, status: probe }]
    )
  }
}
