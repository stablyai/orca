import type { CloudChatAgent } from '../../../shared/agent-launch/cloud/cloud-chat-agent'
import { applyClaudeEnvPatch } from '../../claude-accounts/runtime-auth/environment'
import { startClaudeCloudTurn } from '../claude/claude-cloud-turn'
import { startCodexCloudTurn } from '../codex/codex-cloud-turn'
import type { StartCloudChatTurn } from './cloud-chat-turn'

/** The vendor's CLI as the bridge runs it. */
export type CloudChatProgram = {
  command: string
  prefixArgs: readonly string[]
  cwd: string
  env: NodeJS.ProcessEnv
}

type CloudChatVendor = (program: CloudChatProgram, stateDirectory: string) => StartCloudChatTurn

/** How each vendor's CLI runs one message in its cloud. */
export const CLOUD_CHAT_VENDORS: Record<CloudChatAgent, CloudChatVendor> = {
  'claude-cloud': (program, stateDirectory) => {
    const env = { ...program.env }
    // Claude's cloud needs the claude.ai sign-in, and a key would bill the reads to the API.
    applyClaudeEnvPatch(env, {}, { stripAuthEnv: true })
    // Reads run away from the workspace, whose settings and instructions they must not load.
    return startClaudeCloudTurn({ ...program, env, readerCwd: stateDirectory })
  },
  'codex-cloud': (program) => startCodexCloudTurn(program)
}
