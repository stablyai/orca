/**
 * The bot an agent login comes from, by the Orca token its run carries (ORCA_BOT_TOOLS_TOKEN), which
 * main checks against the tokens it granted. A run's session id or terminal handle never counts.
 */
import { botOfToken, type BotCallerRuntime } from '../bots/access/bot-of-caller'
import type { BrowserPasswordAgentBot } from './browser-password-agent-access-rule'

/**
 * E2E only: a JSON map from a made-up token to a bot id, so a spec can sign in as a bot without
 * starting a bot chat, which would launch a real agent. Read in e2e builds only.
 */
export const BROWSER_PASSWORD_AGENT_E2E_BOTS_ENV = 'ORCA_E2E_BROWSER_PASSWORD_AGENT_BOTS'

function e2eBot(botToken: string): BrowserPasswordAgentBot | null {
  if (import.meta.env.MODE !== 'e2e') {
    return null
  }
  const raw = process.env[BROWSER_PASSWORD_AGENT_E2E_BOTS_ENV]
  let map: unknown = null
  try {
    map = raw ? JSON.parse(raw) : null
  } catch {
    map = null
  }
  if (typeof map !== 'object' || map === null || !(botToken in map)) {
    return null
  }
  const botId: unknown = Object.entries(map).find(([token]) => token === botToken)?.[1]
  return typeof botId === 'string' ? { kind: 'bot', botId, name: botId } : { kind: 'ended' }
}

export function browserPasswordAgentBotOf(
  runtime: Pick<BotCallerRuntime, 'bots'>,
  botToken: string | undefined,
  pairedDeviceId: string | undefined
): BrowserPasswordAgentBot {
  const e2e = botToken && pairedDeviceId === undefined ? e2eBot(botToken) : null
  if (e2e) {
    return e2e
  }
  const caller = botOfToken(runtime, botToken, pairedDeviceId)
  return caller.kind === 'bot'
    ? { kind: 'bot', botId: caller.bot.id, name: caller.bot.name }
    : caller
}
