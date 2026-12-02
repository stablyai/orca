import { describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botSessionInstructions } from './bot-session-instructions'
import type { BotTurnContext } from './bot-turn-context'

describe('standing instructions on every start', () => {
  it('is declared by each agent as its delivery behaves', () => {
    const declared = Object.fromEntries(
      [
        CLAUDE_STRUCTURED_AGENT,
        CODEX_STRUCTURED_AGENT,
        PI_RPC_AGENT,
        ...ACP_LAUNCH_SPECS.map(acpStructuredAgentDefinition)
      ].map((definition) => [definition.agent, definition.instructionsEachStart])
    )
    expect(declared).toEqual({
      claude: false,
      codex: false,
      pi: true,
      grok: false,
      opencode: true,
      opencode2: true,
      omp: true,
      antigravity: false,
      copilot: true,
      kimi: false,
      // cursor-agent reads its rules once per process and keeps none with the session (#48693).
      cursor: true,
      hermes: false,
      kiro: false,
      goose: true,
      aug: true,
      kilo: true,
      'mimo-code': true,
      gemini: true,
      droid: true,
      'qwen-code': true,
      qwenwork: false,
      cline: true,
      devin: false,
      codebuddy: true,
      dsh: true,
      'qoder-cn': true
    })
  })

=======
>>>>>>> 62c6336e16f (Detect QwenWork installation independently