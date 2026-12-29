import { describe, expect, it } from 'vitest'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { ACP_LAUNCH_SPECS } from '../../agent-acp/acp-launch-registry'
import { acpStructuredAgentDefinition } from '../../acp/session/acp-structured-agent-definitions'
import { CLAUDE_STRUCTURED_AGENT } from '../../claude/structured/claude-structured-agent-definition'
import { CODEX_STRUCTURED_AGENT } from '../../codex/structured/launch/codex-structured-agent-definition'
import { PI_RPC_AGENT } from '../../pi/rpc-agent-definition'
import { botSessionInstructions } from './bot-session-instructions'
import type { BotTurnContext } from '../turns/bot-turn-context'

describe('an agent that can replace its opening prompt after open', () => {
  it('is declared by each agent that does', () => {
    const replaced = Object.fromEntries(
      [
        CLAUDE_STRUCTURED_AGENT,
        CODEX_STRUCTURED_AGENT,
        PI_RPC_AGENT,
        ...ACP_LAUNCH_SPECS.map(acpStructuredAgentDefinition)
      ]
        .filter((definition) => definition.instructionsReplacedAfterOpen !== undefined)
        .map((definition) => [definition.agent, definition.instructionsReplacedAfterOpen])
    )
    expect(replaced).toEqual({
      claude: 'resume',
      hermes: 'shared',
      goose: 'shared',
      gemini: 'shared'
    })
  })

  it('reaches the rules a launch records, next to what the agent was given', async () => {
    const bot = {
      id: 'b1',
      name: 'Scout',
      agent: 'cursor' as const,
      folderWorkspaceId: 'home',
      choices: BOT_WORK_CHOICE_DEFAULTS
    }
    const launchedWith = async (
      instructionsEachStart: boolean,
      instructionsReplacedAfterOpen?: 'resume' | 'shared'
    ) => {
      const launched: Parameters<BotTurnContext['launched']>[] = []
      await botSessionInstructions(
        {
          launched: (...args) => launched.push(args),
          linkedSkillsLaunched: () => {}
        },
        [bot],
        {
          sessionId: 's1',
          provider: 'cursor',
          instructionsKey: 'recorded-key',
          forkedFrom: undefined,
          location: { workspaceId: folderWorkspaceKey('home') },
          providerHandleChain: [{ nativeId: 'cursor-session' }],
          instructionsEachStart,
          instructionsReplacedAfterOpen
        },
        '/bots/scout',
        null,
        { readText: async () => null }
      )
      const [, , , , startsFresh, rules] = launched[0]
      return {
        startsFresh,
        delivered: rules.delivered,
        rebuilt: rules.rebuilt,
        replacedAfterOpen: rules.replacedAfterOpen
      }
    }
    expect(await launchedWith(false, 'resume')).toEqual({
      startsFresh: false,
      delivered: false,
      rebuilt: false,
      replacedAfterOpen: 'resume'
    })
    expect(await launchedWith(true, 'shared')).toEqual({
      startsFresh: true,
      delivered: true,
      rebuilt: true,
      replacedAfterOpen: 'shared'
    })
    expect((await launchedWith(true)).replacedAfterOpen).toBeUndefined()
  })
})
