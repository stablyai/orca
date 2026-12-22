// Which installed agent can make an avatar right now: Codex, Grok, then Antigravity.
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import {
  AVATAR_IMAGE_AGENTS,
  type AvatarGenerationCapability,
  type AvatarImageAgent
} from '../../shared/avatar-generation/avatar-generation-contract'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { resolveGrokHomeDir } from '../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { withCliCommandLookupPass } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import {
  findSourceControlAgentBinary,
  spawnSourceControlAgent
} from '../text-generation/execution/source-control-agent-launch'
import { killSourceControlAgentProcess } from '../text-generation/execution/source-control-agent-termination'
import { agyCredentialPresence } from '../antigravity/agy-credential-presence'
import {
  agyHomeCanAuthWithoutGoogleLogin,
  agyHomeMayUseFileGateway
} from '../antigravity/agy-non-google-auth'
import { envHasGeminiApiKey, envValue } from '../antigravity/antigravity-chat-credential'
import { antigravityUserHome } from '../antigravity/antigravity-chat-user-skills'
import { agySignsInWithPersonalGoogle } from '../antigravity/antigravity-host-acp'

const PROBE_TIMEOUT_MS = 10_000
// A sign-in check slower than this counts as unknown, so it can't hold up the picker.
const AGY_LOGIN_CHECK_TIMEOUT_MS = 3_000

// These move agy's folders or carry a token, so agy may be signed in where Orca doesn't look.
const AGY_LOGIN_ELSEWHERE = [
  'ANTIGRAVITY_GEMINI_DIR',
  'ANTIGRAVITY_APP_DATA_DIR',
  'ANTIGRAVITY_CONFIG_REL_DIR',
  'JETSKI_APP_DATA_DIR',
  'JETSKI_OAUTH_TOKEN'
]

type AgentProbe = 'ready' | 'signed-out' | 'unavailable'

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
  if (!binary) {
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
    const timer = setTimeout(() => {
      void killSourceControlAgentProcess(child).catch(() => {})
      resolve(null)
    }, PROBE_TIMEOUT_MS)
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf-8')
    })
    child.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    child.on('close', (code: number | null) => {
      clearTimeout(timer)
      resolve(code === 0 ? stdout : null)
    })
  })
}

/** `codex features list` prints one `name  stage  enabled` row per feature. */
export function codexImageGenerationEnabled(featureList: string): boolean {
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

/** Only when agy could do nothing but open Google's sign-in page; anything unreadable is not that. */
async function agySignedOut(env: NodeJS.ProcessEnv): Promise<boolean> {
  if (envHasGeminiApiKey(env) || AGY_LOGIN_ELSEWHERE.some((name) => envValue(env, name)?.trim())) {
    return false
  }
  const home = antigravityUserHome(env)
  const [google, otherAuth, gateway] = await Promise.all([
    agySignsInWithPersonalGoogle(home),
    agyHomeCanAuthWithoutGoogleLogin(home, env),
    agyHomeMayUseFileGateway(home, env)
  ])
  if (!google || otherAuth || gateway) {
    return false
  }
  const signal = AbortSignal.timeout(AGY_LOGIN_CHECK_TIMEOUT_MS)
  return (await agyCredentialPresence(home, { env, signal })) === 'absent'
}

async function probeAntigravity(env: NodeJS.ProcessEnv | undefined): Promise<AgentProbe> {
  if ((await quickOutput('agy', ['--version'], env)) === null) {
    return 'unavailable'
  }
  const check = agySignedOut(env ?? process.env)
  return (await withTimeout(check, AGY_LOGIN_CHECK_TIMEOUT_MS, false)) ? 'signed-out' : 'ready'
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
