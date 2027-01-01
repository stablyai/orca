import { addWslEnvKeys } from '#shared/shell/wsl/wsl-env'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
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

const intentKeys = [
  OPENCODE_STARTUP_PROMPT_SHA256_ENV,
  OPENCODE_STARTUP_PROMPT_NONCE_ENV,
  OPENCODE_STARTUP_PROMPT_ENDPOINT_ENV,
  OPENCODE_STARTUP_PROMPT_BODY_ENV,
  OPENCODE_STARTUP_PROMPT_SHELL_ENV,
  OPENCODE_STARTUP_EFFORT_ENV
]

/** Takes the startup prompt and effort out of the launch: no key may reach the terminal unless set again. */
function takeStartupIntent(env: Record<string, string> | undefined, envToDelete: string[]) {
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
    intent.digest &&
    intent.body &&
    command &&
    (intent.shell === 'posix' || intent.shell === 'powershell' || intent.shell === 'cmd') &&
    createHash('sha256').update(intent.body).digest('hex') === intent.digest
  ) {
    const parsed = tokenizeStartupCommand(command, intent.shell)
    const last = parsed.ok ? parsed.tokens.length - 1 : -1
    if (
      parsed.ok &&
      !isOpenCodeRunCommand(parsed.tokens, intent.shell) &&
      parsed.tokens.filter((token) => token === '--prompt').length === 1 &&
      parsed.tokens[last - 1] === '--prompt' &&
      parsed.tokens[last] === intent.body &&
      !parsed.spans[last].divergesFromShell &&
      !parsed.spans[last - 1].divergesFromShell
    ) {
      const endpoint = agentHookServer.endpointFilePath
      if (endpoint) {
        launchEnv[OPENCODE_STARTUP_PROMPT_SHA256_ENV] = intent.digest
        launchEnv[OPENCODE_STARTUP_PROMPT_BODY_ENV] = intent.body
        launchEnv[OPENCODE_STARTUP_PROMPT_NONCE_ENV] = randomUUID()
        launchEnv[OPENCODE_STARTUP_PROMPT_ENDPOINT_ENV] = endpoint
        if (installOpenCodeStartupPromptForLaunch(launchEnv, false, probeEnv)) {
          for (const key of [
            'OPENCODE_CONFIG_DIR',
            'ORCA_OPENCODE_CONFIG_DIR',
            'ORCA_OPENCODE_SOURCE_CONFIG_DIR'
          ]) {
            const deletion = options.envToDelete.indexOf(key)
            if (launchEnv[key] && deletion !== -1) {
              options.envToDelete.splice(deletion, 1)
            }
          }
        }
        const nonce = launchEnv[OPENCODE_STARTUP_PROMPT_NONCE_ENV]
        if (nonce && reserveOpenCodeStartupPrompt(nonce, intent.digest)) {
          command = command.slice(0, parsed.spans[last - 1].start).trimEnd()
        } else {
          for (const key of intentKeys) {
            delete launchEnv[key]
          }
        }
        for (const key of intentKeys) {
          if (launchEnv[key]) {
            options.envToDelete.splice(options.envToDelete.indexOf(key), 1)
          }
        }
      }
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
