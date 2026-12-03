import { createHmac, randomBytes } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { isTuiAgent } from '../../shared/agent-launch/catalog/tui-agent-config'
import { stripInheritedAgentSessionEnv } from '../../shared/agent-launch/startup/parent-agent-session-env'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { overlayEnvironmentVariables } from '../../shared/shell/launch/environment-overlay'
import { normalizeCodexRuntimeSelection } from '../codex-accounts/account-management/runtime-selection'
import { getCommitMessageAgentSpec } from '../../shared/source-control/ai/generation/commit-message-agent-spec'
import { WorkflowAuthoringError } from '../../shared/pipelines/v3/workflow-authoring-contract'
import { agentModelCatalogFingerprint } from '../native-chat/agent-model-catalog/agent-model-catalog-fingerprint'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { resolveHostStructuredAgentLaunchEnvironment } from '../runtime/agent-session/launch/structured-agent-launch-support'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runIsolatedGeneration } from './isolated-cli-generation'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { acpLaunchSpecForAccount } from '../acp/launch/acp-launch-command'
import { isAntigravityAgyOrcaAccountHome } from '../antigravity/antigravity-agy-orca-home'
import { launchAntigravityChatAuth } from '../antigravity/antigravity-chat-auth-environment'
import {
  hasAntigravityChatApiKey,
  readAntigravityChatApiKey
} from '../antigravity/antigravity-chat-api-key-store'
import { envValue } from '../antigravity/antigravity-chat-credential'
import { generateAntigravityApiText } from '../antigravity/antigravity-isolated-text'
import { resolveAcpLaunchInvocation } from '../acp/launch/acp-structured-launch-resolution'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { openCodeStatelessTextConnection } from '../opencode/text-tasks/opencode-stateless-text-connection'
import { OpenCodeStatelessTextRefusal } from '../opencode/text-tasks/opencode-stateless-text-request'

type ConnectionRuntime = Pick<
  OrcaRuntimeService,
  'requireStore' | 'resolveStructuredAgentAccountHome'
>
type ConnectionSettings = ReturnType<ReturnType<ConnectionRuntime['requireStore']>['getSettings']>
type GenerateSelection = { model: string; effort?: string }

const connectionSecret = randomBytes(32)

function unavailable(
  message: string,
  reason:
    | 'isolated_adapter_unavailable'
    | 'isolated_command_override'
    | 'connection_unavailable' = 'isolated_adapter_unavailable'
) {
  return { available: false, reason, message } as const
}

const missingConnection = unavailable(
  'The selected Orca connection is unavailable.',
  'connection_unavailable'
)
const commandOverride = unavailable(
  'The selected CLI wrapper has launch arguments that cannot be used for isolated generation.',
  'isolated_command_override'
)

export async function isolatedGenerationConnection(runtime: ConnectionRuntime, agent: string) {
  const settings = runtime.requireStore().getSettings()
  const metadata = structuredAgentRuntimeMetadata(agent)
  if (!metadata || !isTuiAgent(agent) || settings.disabledTuiAgents?.includes(agent)) {
    return missingConnection
  }
  try {
    if (agent === 'antigravity') {
      return await antigravityApiConnection(runtime, settings)
    }
    if (agent === 'opencode' || agent === 'opencode2') {
      return await openCodeConnection(runtime, settings, agent)
    }
    if (agent === 'copilot') {
      return unavailable(
        'Copilot draft generation requires startup isolation for hooks, plugins and MCP on the active Chat account.'
      )
    }
    if (agent === 'grok') {
      return unavailable(
        'Grok headless retains MCP tools. Its model listing does not identify the effective API endpoint and credential for each model, which are required for an isolated xAI API call.'
      )
    }
    const spec = getCommitMessageAgentSpec(agent)
    if (!metadata.chatProgram || !spec?.isolatedGeneration) {
      return unavailable(
        'This Orca connection has no adapter that can pin its model and disable provider tools before sending text.'
      )
    }
    const home = await runtime.resolveStructuredAgentAccountHome(agent, 'catalog')
    if (!isLegacyAgentSessionAccountHome(home) || !isAbsolute(home.path)) {
      return missingConnection
    }
    if (agent === 'codex') {
      const selected = normalizeCodexRuntimeSelection(settings).host
      const saved = settings.codexManagedAccounts?.find(({ id }) => id === selected)
      if (
        selected &&
        (!saved ||
          normalizeRuntimePathForComparison(saved.managedHomePath) !==
            normalizeRuntimePathForComparison(home.path))
      ) {
        return missingConnection
      }
    }
    const base = await resolveHostStructuredAgentLaunchEnvironment(agent, settings)
    const { command, env, prefixArgs } = await metadata.chatProgram.resolve(base, settings)
    if (prefixArgs.length) {
      return commandOverride
    }
    if (!isAbsolute(command)) {
      return missingConnection
    }
    const pinnedEnv = overlayEnvironmentVariables(
      env,
      { [home.variable]: home.path },
      process.platform
    )
    stripInheritedAgentSessionEnv(pinnedEnv)
    const catalogFingerprint = agentModelCatalogFingerprint({
      agent,
      accountHome: home,
      wslDistro: null
    })
    const revision = agentModelCatalogStore.retirementRevision(agent)
    return {
      available: true,
      id: connectionIdentity(agent, catalogFingerprint, [
        command,
        Object.entries(pinnedEnv).sort()
      ]),
      catalogFingerprint,
      waitForListing: true,
      effort: spec.effortFlag.length ? 'cli' : 'unsupported',
      generate: ({ model, effort }: GenerateSelection, prompt: string, signal?: AbortSignal) =>
        runIsolatedGeneration({
          agent,
          model,
          effort,
          prompt,
          command,
          env: pinnedEnv,
          signal,
          current: () => agentModelCatalogStore.retirementRevision(agent) === revision
        })
    } as const
  } catch {
    return missingConnection
  }
}

function connectionIdentity(agent: string, catalogFingerprint: string, route: unknown) {
  return createHmac('sha256', connectionSecret)
    .update(
      JSON.stringify([catalogFingerprint, agentModelCatalogStore.retirementRevision(agent), route])
    )
    .digest('hex')
}

function apiConnection(
  agent: string,
  catalogFingerprint: string,
  identity: unknown,
  effort: 'variant' | 'unsupported',
  generate: (
    selection: GenerateSelection,
    prompt: string,
    signal?: AbortSignal
  ) => Promise<string | null>
) {
  return {
    available: true,
    catalogFingerprint,
    id: connectionIdentity(agent, catalogFingerprint, identity),
    waitForListing: false,
    effort,
    generate: async (selection: GenerateSelection, prompt: string, signal?: AbortSignal) => {
      const rawOutput = await generate(selection, prompt, signal)
      return rawOutput
        ? { success: true as const, rawOutput }
        : {
            success: false as const,
            error: 'The provider did not return text for the selected model.'
          }
    }
  } as const
}

async function openCodeConnection(
  runtime: ConnectionRuntime,
  settings: ConnectionSettings,
  agent: 'opencode' | 'opencode2'
) {
  const spec = acpLaunchSpecFor(agent)
  const home = await runtime.resolveStructuredAgentAccountHome(agent, 'catalog')
  if (!spec || isLegacyAgentSessionAccountHome(home)) {
    return missingConnection
  }
  const readInvocation = async (accountHome: typeof home, launchSettings: ConnectionSettings) => {
    const invocation = await resolveAcpLaunchInvocation(spec, accountHome, {
      resolveEnvironment: () => resolveHostStructuredAgentLaunchEnvironment(agent, launchSettings),
      resolveCommandSettings: () => launchSettings,
      dataDirectory: getProfileUserDataPath()
    })
    stripInheritedAgentSessionEnv(invocation.env)
    return invocation
  }
  const { command, prefixArgs, env } = await readInvocation(home, settings)
  if (prefixArgs.length) {
    return commandOverride
  }
  if (!isAbsolute(command)) {
    return missingConnection
  }
  const catalogFingerprint = agentModelCatalogFingerprint({
    agent,
    accountHome: home,
    wslDistro: null
  })
  const environmentIdentity = JSON.stringify(Object.entries(env).sort())
  const adapter = await openCodeStatelessTextConnection(command, env, async () => {
    const currentHome = await runtime.resolveStructuredAgentAccountHome(agent, 'catalog')
    if (
      isLegacyAgentSessionAccountHome(currentHome) ||
      catalogFingerprint !==
        agentModelCatalogFingerprint({ agent, accountHome: currentHome, wslDistro: null })
    ) {
      return false
    }
    const currentSettings = runtime.requireStore().getSettings()
    if (currentSettings.disabledTuiAgents?.includes(agent)) {
      return false
    }
    const current = await readInvocation(currentHome, currentSettings)
    return (
      current.command === command &&
      !current.prefixArgs.length &&
      JSON.stringify(Object.entries(current.env).sort()) === environmentIdentity
    )
  })
  if (!adapter.available) {
    return unavailable(adapter.message)
  }
  return apiConnection(
    agent,
    catalogFingerprint,
    adapter.identity,
    'variant',
    async ({ model, effort }, prompt, signal) => {
      try {
        return await adapter.generate(model, prompt, signal, effort)
      } catch (error) {
        if (error instanceof OpenCodeStatelessTextRefusal) {
          throw new WorkflowAuthoringError({ code: error.code, message: error.message })
        }
        throw error
      }
    }
  )
}

async function antigravityApiConnection(runtime: ConnectionRuntime, settings: ConnectionSettings) {
  const agent = 'antigravity'
  const home = await runtime.resolveStructuredAgentAccountHome(agent, 'catalog')
  const spec = acpLaunchSpecFor(agent)
  const auth =
    spec &&
    launchAntigravityChatAuth(acpLaunchSpecForAccount(spec, home), settings.antigravityChatAuth)
  if (!isAntigravityAgyOrcaAccountHome(home) || auth?.method !== 'gemini-api-key') {
    return unavailable(
      auth?.method === 'agent-platform'
        ? 'Antigravity Agent Platform lists agy model slugs. It does not expose their exact publisher model IDs for isolated Google Cloud text generation.'
        : 'Antigravity Google sign-in uses the agy agent. Its headless permissions gate tool execution, and its Google login has no documented tool-free text API for the listed models.'
    )
  }
  const env = await resolveHostStructuredAgentLaunchEnvironment(agent, settings)
  const saved = await hasAntigravityChatApiKey()
  const apiKey = saved ? await readAntigravityChatApiKey() : envValue(env, 'GEMINI_API_KEY')?.trim()
  if (!apiKey) {
    return unavailable('The selected Antigravity account has no readable Gemini API key.')
  }
  if (envValue(env, 'GOOGLE_GEMINI_BASE_URL')?.trim()) {
    return unavailable(
      'The selected Antigravity account uses a custom Gemini endpoint whose text-only contract is unverified.'
    )
  }
  const catalogFingerprint = agentModelCatalogFingerprint({
    agent,
    accountHome: home,
    wslDistro: null
  })
  return apiConnection(
    agent,
    catalogFingerprint,
    [saved, apiKey],
    'unsupported',
    ({ model }, prompt, signal) => generateAntigravityApiText({ apiKey, model, prompt, signal })
  )
}
