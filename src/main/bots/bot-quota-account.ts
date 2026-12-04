import { homedir } from 'node:os'
import { join } from 'node:path'
import { botHomeFolder } from './bot-home'
import { claudeBotUsesSubscription } from './claude-bot-quota-settings'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import {
  agentSessionAccountHomePath,
  agentSessionAccountHomesEqual
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { codexLaunchUsesOpenAiProvider } from '../codex/structured/launch/codex-structured-launch-args'
import { isCodexSubscriptionAuth } from '../codex-accounts/credentials/codex-account-identity'
import { MAX_AGENT_STATE_FILE_BYTES } from '../codex/configuration/agent-state-file-reader'
import { structuredAgentConfiguredArgs } from '../native-chat/agent-launch/structured-agent-configured-args'
import type { Bot } from '../../shared/bot-types'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { resolveGrokHomeDir } from '../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { savedChatAuthUsesAgyLogin } from '../antigravity/antigravity-chat-route'
import { antigravityHostAccountHome } from '../antigravity/antigravity-host-acp'
import { openCodeAcpAccountBinding } from '../opencode/accounts/opencode-structured-account-home'
import { resolveOpenCodeGoApiKey } from '../rate-limits/providers/opencode-go/opencode-go-api-key-source'
import { quotaReadingMatches } from '../rate-limits/rate-limit-reading-identity'
import { kimiQuotaReadingMatches } from '../rate-limits/providers/kimi/kimi-fetcher'
import { readGrokQuotaIdentity } from '../rate-limits/providers/grok/grok-auth'
import { cursorAccountFingerprint } from '../rate-limits/providers/cursor/cursor-fetcher'
import { readCursorCliAuthSession } from '../rate-limits/providers/cursor/cursor-auth'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { usageLimitAccountSources } from '../runtime/agent-session/installation/usage-limit-account-usage'
import { resolveHostStructuredAgentLaunchEnvironment } from '../runtime/agent-session/launch/structured-agent-launch-support'

async function codexHomeFile(home: string, name: string): Promise<string | null> {
  try {
    const file = await readNodeFileWithinLimit(join(home, name), MAX_AGENT_STATE_FILE_BYTES, {
      regularFileOnly: true
    })
    return file.buffer.toString('utf8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

export async function botQuotaAccountMatches(
  runtime: Pick<OrcaRuntimeService, 'requireStore' | 'resolveStructuredAgentAccountHome'>,
  sources: ReturnType<typeof usageLimitAccountSources>,
  rates: Pick<RateLimitService, 'antigravityUsageAccountMatches'>,
  bot: Pick<Bot, 'agent' | 'folder'>,
  reading: ProviderRateLimits,
  model?: string
): Promise<boolean> {
  const { agent } = bot
  const settings = runtime.requireStore().getSettings()
  if (agent === 'claude' || agent === 'codex') {
    const home = await runtime.resolveStructuredAgentAccountHome(agent)
    const path = agentSessionAccountHomePath(home)
    if (!path) {
      return false
    }
    const args = structuredAgentConfiguredArgs(agent, settings)
    if (agent === 'codex') {
      const env = await resolveHostStructuredAgentLaunchEnvironment(agent, settings)
      if (
        env.OPENAI_BASE_URL ||
        env.CHATGPT_BASE_URL ||
        !codexLaunchUsesOpenAiProvider(args, (await codexHomeFile(path, 'config.toml')) ?? '')
      ) {
        return false
      }
      // A fresh reading can outlive a switch to API-key billing in the same home.
      const auth = await codexHomeFile(path, 'auth.json')
      if (
        auth === null
          ? env.OPENAI_API_KEY || env.CODEX_API_KEY
          : !isCodexSubscriptionAuth(JSON.parse(auth))
      ) {
        return false
      }
    } else if (!(await claudeBotUsesSubscription(path, botHomeFolder(bot), args))) {
      return false
    }
    const scope = await sources.accountUsage(agent, home)
    return scope?.account?.read() === reading
  }
  if (agent === 'antigravity') {
    const home = await runtime.resolveStructuredAgentAccountHome(agent, 'catalog')
    return (
      savedChatAuthUsesAgyLogin(settings.antigravityChatAuth) &&
      agentSessionAccountHomesEqual(home, antigravityHostAccountHome(homedir())) &&
      (await rates.antigravityUsageAccountMatches(reading))
    )
  }
  const env = await resolveHostStructuredAgentLaunchEnvironment(agent, settings)
  if (agent === 'kimi') {
    const path = agentSessionAccountHomePath(await runtime.resolveStructuredAgentAccountHome(agent))
    return !!path && kimiQuotaReadingMatches(path, env, model, reading)
  }
  if (agent === 'grok') {
    if (
      env.XAI_API_KEY ||
      resolveGrokHomeDir(env, env.HOME ?? env.USERPROFILE) !== resolveGrokHomeDir()
    ) {
      return false
    }
    const identity = await readGrokQuotaIdentity()
    return !!identity && quotaReadingMatches(reading, identity)
  }
  if (agent === 'cursor') {
    if (
      env.CURSOR_API_KEY ||
      env.CURSOR_CONFIG_DIR ||
      ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'APPDATA'].some(
        (key) => env[key] !== process.env[key]
      )
    ) {
      return false
    }
    const auth = await readCursorCliAuthSession()
    return (
      auth.status === 'ok' &&
      reading.usageMetadata?.credentialSource !== 'desktop' &&
      cursorAccountFingerprint(auth.session) === reading.usageMetadata?.authProvenance
    )
  }
  if (agent === 'opencode' || agent === 'opencode2') {
    const home = await runtime.resolveStructuredAgentAccountHome(agent)
    const environment = openCodeAcpAccountBinding().environment(home, env)
    const key = await resolveOpenCodeGoApiKey({
      environment,
      backend: agent === 'opencode2' ? 'v2' : undefined
    })
    return (
      key.status === 'found' &&
      quotaReadingMatches(
        reading,
        key.tier === 'opencode-console-login' ? JSON.stringify([key.orgId, key.key]) : key.key
      )
    )
  }
  return false
}
