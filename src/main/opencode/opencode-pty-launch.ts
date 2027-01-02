import { addWslEnvKeys } from '#shared/shell/wsl/wsl-env'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { flagPromptArgs } from '#shared/agent-launch/catalog/agent-prompt-flags'
import { randomUUID, createHash } from 'node:crypto'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import {
  tokenizeStartupCommand,
  type AgentStartupShell
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { isOpenCodeRunCommand } from '#shared/agent-status/process/opencode-headless-command'
import {
  OPENCODE_STARTUP_PROMPT_SHA256_ENV,
  OPENCODE_STARTUP_PROMPT_NONCE_ENV,
  OPENCODE_STARTUP_PROMPT_ENDPOINT_ENV,
  OPENCODE_STARTUP_PROMPT_BODY_ENV,
  OPENCODE_STARTUP_PROMPT_SHELL_ENV,
  OPENCODE_STARTUP_EFFORT_ENV
} from '#shared/agent-launch/startup/opencode-startup-prompt'

import { deleteRequestedEnvKeys } from '../pty/host-env/path'
import { probeOpenCodeLaunchCapabilities } from './model-launch/opencode-launch-capabilities'
import { reserveOpenCodeStartupPrompt } from './startup-prompts/opencode-startup-prompt-owner'
import { installOpenCodeStartupPromptForLaunch } from './startup-prompts/opencode-startup-prompt-installer'
import { needsOpenCodePrivateServer, withOpenCodeStandaloneServer } from './opencode-private-server'
import { applyOpenCodeRootModelOverlay } from './model-launch/opencode-root-model-launch'

type StartupIntent = Record<'digest' | 'body' | 'shell' | 'effort', string | undefined>

const intentKeys = [
  OPENCODE_STARTUP_PROMPT_SHA256_ENV,
  OPENCODE_STARTUP_PROMPT_NONCE_ENV,
  OPENCODE_STARTUP_PROMPT_ENDPOINT_ENV,
  OPENCODE_STARTUP_PROMPT_BODY_ENV,
  OPENCODE_STARTUP_PROMPT_SHELL_ENV,
  OPENCODE_STARTUP_EFFORT_ENV
]

/** Takes the startup prompt and effort out of the launch: no key may reach the terminal unless set again. */
function takeStartupIntent(
  env: Record<string, string> | undefined,
  envToDelete: string[]
): StartupIntent {
  const intent = {
    digest: env?.[OPENCODE_STARTUP_PROMPT_SHA256_ENV],
    body: env?.[OPENCODE_STARTUP_PROMPT_BODY_ENV],
    shell: env?.[OPENCODE_STARTUP_PROMPT_SHELL_ENV],
    effort: env?.[OPENCODE_STARTUP_EFFORT_ENV]
  }
  if (env) {
    delete env.ORCA_OPENCODE_PLUGIN_API
    for (const key of intentKeys) {
      delete env[key]
    }
  }
  // Providers merge their own ambient environment after this preparation.
  for (const key of ['ORCA_OPENCODE_PLUGIN_API', ...intentKeys]) {
    if (!envToDelete.includes(key)) {
      envToDelete.push(key)
    }
  }
  return intent
}

type TrailingPrompt = { digest: string; body: string; start: number }

/** Finds the prompt Orca typed as the command's last `--prompt`, or null when it is not surely that one. */
function findTrailingPrompt(command: string, intent: StartupIntent): TrailingPrompt | null {
  const { digest, body, shell } = intent
  if (
    !digest ||
    !body ||
    (shell !== 'posix' && shell !== 'powershell' && shell !== 'cmd') ||
    createHash('sha256').update(body).digest('hex') !== digest
  ) {
    return null
  }
  const parsed = tokenizeStartupCommand(command, shell)
  if (!parsed.ok || isOpenCodeRunCommand(parsed.tokens, shell)) {
    return null
  }
  const { tokens, spans } = parsed
  const promptArgs = flagPromptArgs(body)
  const first = tokens.length - promptArgs.length
  return tokens.slice(0, first).every((token) => token !== '--prompt') &&
    promptArgs.every(
      (arg, index) => tokens[first + index] === arg && !spans[first + index].divergesFromShell
    )
    ? { digest, body, start: spans[first].start }
    : null
}

/** Lets Orca's OpenCode plugin enter the prompt. Answers false when it can't: the command keeps it then. */
function handPromptToPlugin(
  prompt: TrailingPrompt,
  launchEnv: Record<string, string>,
  probeEnv: Record<string, string>,
  envToDelete: string[]
): boolean {
  const endpoint = agentHookServer.endpointFilePath
  if (!endpoint) {
    return false
  }
  launchEnv[OPENCODE_STARTUP_PROMPT_SHA256_ENV] = prompt.digest
  launchEnv[OPENCODE_STARTUP_PROMPT_BODY_ENV] = prompt.body
  launchEnv[OPENCODE_STARTUP_PROMPT_NONCE_ENV] = randomUUID()
  launchEnv[OPENCODE_STARTUP_PROMPT_ENDPOINT_ENV] = endpoint
  if (installOpenCodeStartupPromptForLaunch(launchEnv, false, probeEnv)) {
    for (const key of [
      'OPENCODE_CONFIG_DIR',
      'ORCA_OPENCODE_CONFIG_DIR',
      'ORCA_OPENCODE_SOURCE_CONFIG_DIR'
    ]) {
      const deletion = envToDelete.indexOf(key)
      if (launchEnv[key] && deletion !== -1) {
        envToDelete.splice(deletion, 1)
      }
    }
  }
  const nonce = launchEnv[OPENCODE_STARTUP_PROMPT_NONCE_ENV]
  const reserved = Boolean(nonce) && reserveOpenCodeStartupPrompt(nonce, prompt.digest)
  for (const key of intentKeys) {
    if (!reserved) {
      delete launchEnv[key]
    } else if (launchEnv[key]) {
      envToDelete.splice(envToDelete.indexOf(key), 1)
    }
  }
  return reserved
}

export async function prepareOpenCodePtyLaunch(options: {
  command: string | undefined
  agent?: TuiAgent
  env: Record<string, string> | undefined
  envToDelete: string[]
  cwd?: string
  connectionId?: string | null
  isFreshLaunch: boolean
  wsl?: { distro?: string }
  shell?: AgentStartupShell
}): Promise<{ env: Record<string, string> | undefined; command: string | undefined }> {
  let command = options.command
  const env = options.env ? { ...options.env } : undefined
  const intent = takeStartupIntent(env, options.envToDelete)
  if (options.connectionId || !options.isFreshLaunch) {
    return { env, command }
  }
  const probeEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries({ ...process.env, ...env })) {
    if (value !== undefined) {
      probeEnv[key] = value
    }
  }
  deleteRequestedEnvKeys(probeEnv, options.envToDelete)
  const capabilities = await probeOpenCodeLaunchCapabilities({
    ...options,
    env: probeEnv
  })
  if (!capabilities || capabilities.pluginApi === 'unknown') {
    return { env, command }
  }
  const launchEnv: Record<string, string> = {
    ...env,
    ORCA_OPENCODE_PLUGIN_API: capabilities.pluginApi
  }
  options.envToDelete.splice(options.envToDelete.indexOf('ORCA_OPENCODE_PLUGIN_API'), 1)
  if (
    capabilities.promptMode === 'prefill' &&
    !options.wsl &&
    launchEnv.ORCA_AGENT_LAUNCH_TOKEN &&
    command
  ) {
    const prompt = findTrailingPrompt(command, intent)
    if (prompt && handPromptToPlugin(prompt, launchEnv, probeEnv, options.envToDelete)) {
      command = command.slice(0, prompt.start).trimEnd()
    }
  }
  if (capabilities.pluginApi === 'v2' && options.shell && !options.wsl && command) {
    command = await applyOpenCodeRootModelOverlay({
      command,
      shell: options.shell,
      version: capabilities.version,
      launchEnv,
      probeEnv,
      envToDelete: options.envToDelete,
      cwd: options.cwd,
      promptBody: intent.body,
      effort: intent.effort
    })
    // Only launches that would start the shared service may claim its port.
    const standalone = withOpenCodeStandaloneServer(command, options.shell)
    if (standalone !== command && needsOpenCodePrivateServer(probeEnv)) {
      command = standalone
    }
  }
  if (options.wsl) {
    addWslEnvKeys(launchEnv, ['ORCA_OPENCODE_PLUGIN_API'])
  }
  return { env: launchEnv, command }
}
