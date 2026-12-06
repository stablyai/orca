import { describe, expect, it } from 'vitest'
import type { InitializeResponse } from '../../generated/acp-protocol.generated'
import {
  deliverOptionalAcpInstructions,
  orcaTakesSystemPrompt
} from '../acp-optional-instructions'
import { botRulesBlock, botSessionPreamble } from '../../../bots/bot-preamble'

const initWithMeta = (_meta?: Record<string, unknown>): InitializeResponse => ({
  protocolVersion: 1,
  agentCapabilities: _meta === undefined ? undefined : { _meta }
})

describe('optional ACP instructions and custom bot preamble', () => {
  it('checks _meta.orca.systemPrompt.append === true before advertising session meta support', () => {
    expect(orcaTakesSystemPrompt(initWithMeta({ orca: { systemPrompt: { append: true } } }))).toBe(
      true
    )
    expect(orcaTakesSystemPrompt(initWithMeta({ orca: { systemPrompt: { append: false } } }))).toBe(
      false
    )
    expect(orcaTakesSystemPrompt(initWithMeta({}))).toBe(false)
    expect(orcaTakesSystemPrompt(initWithMeta(undefined))).toBe(false)
  })

  it('produces optional session/new _meta.orca.systemPrompt.append launch instructions', async () => {
    expect(deliverOptionalAcpInstructions.eachStart).toBe(false)
    const launch = await deliverOptionalAcpInstructions.launch({
      text: 'Follow SOUL.md carefully.',
      file: async () => '/tmp/unused.md',
      folder: async () => '/tmp/unused',
      emptyFolder: async () => '/tmp/empty',
      env: {},
      cwd: '/tmp/bot-home',
      version: null
    })
    expect(launch).toEqual({
      sessionMeta: { orca: { systemPrompt: { append: 'Follow SOUL.md carefully.' } } },
      takesSessionMeta: orcaTakesSystemPrompt,
      sessionMetaOptional: true
    })
  })

  it('renders bot preamble for custom ACP agents without passing custom id to worker-start', async () => {
    const customAgent = 'custom-acp-chatgpt-dot' as const
    const preamble = await botSessionPreamble(
      [
        {
          name: 'Dot',
          agent: customAgent,
          folderWorkspaceId: 'ws-dot'
        }
      ],
      {
        workspaceId: 'folder:ws-dot',
        launchDirectory: '/tmp/dot-home',
        provider: customAgent
      },
      {
        readText: async (path) => (path.endsWith('SOUL.md') ? 'Be helpful.' : 'Likes coffee.')
      }
    )

    expect(preamble).toContain('You are Dot, a bot that runs in Orca.')
    expect(preamble).toContain('Be helpful.')
    expect(preamble).toContain('Likes coffee.')
    expect(preamble).toContain('--agent <agent>')
    expect(preamble).not.toContain(`--agent ${customAgent}`)

    const built = botRulesBlock(customAgent)
    expect(built).toContain('an installed coding agent')
  })
})
