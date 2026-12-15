import type { BotAgent } from '../../shared/bot-types'

export type BotToolsFolder = {
  /** The relay grant's owner: the bot, or the host list's reserved owner. */
  botId: string
  folder: string
  /** Claude: a folder of Orca's own where the CLI keeps the bot's servers to sign them in. */
  signInFolder: string
  /** The home folders of this host's other bots on the same agent, which may share a sign-in. */
  otherBotFolders: readonly string[]
  /** The bot takes the host's MCP list too, so its token keeps reaching it; absent for the list's own. */
  hostMcpServers?: boolean
  /** Host-MCP revocation generation captured alongside `hostMcpServers` so a disable wins over awaits. */
  hostRevocationGeneration?: number
}

/** The agent CLI a Claude Code or Codex bot's turns run, as the host would launch it now. */
export type BotToolsCli = BotToolsFolder & {
  agent: 'claude' | 'codex'
  command: string
  prefixArgs: string[]
  env: Record<string, string>
  /** Claude: its config dir when not the default; Codex: its CODEX_HOME. */
  accountHome: string | null
}

/** OpenCode bots also expose their resolved launch environment so inherited config reads match a turn. */
export type BotToolsOpenCodeHome = BotToolsFolder & {
  agent: 'opencode' | 'opencode2'
  env?: Record<string, string>
}

/** A bot's tools on this host. Only Claude Code and Codex have a CLI Orca checks and signs them in
 *  through; another agent's tools are its folder's file, delivered at launch. */
export type BotToolsHome =
  | BotToolsCli
  | BotToolsOpenCodeHome
  | (BotToolsFolder & {
      agent: Exclude<BotAgent, BotToolsCli['agent'] | BotToolsOpenCodeHome['agent']>
    })

export const hasBotToolsCli = (home: BotToolsHome): home is BotToolsCli =>
  home.agent === 'claude' || home.agent === 'codex'
