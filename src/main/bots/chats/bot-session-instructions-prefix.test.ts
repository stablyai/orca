import { describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { botSessionInstructions } from './bot-session-instructions'

// The bot's standing block goes to each agent's system-prompt slot (Claude's append, Codex's
// developer instructions, Grok's _meta.rules, agy's systemPrompt.append), where a byte that differs
// between turns or chats of one bot costs the provider's prompt cache (#50919).
describe('bot standing instructions as a prompt-cache prefix', () => {
  const files: Record<string, string> = {
    '/bots/scout/SOUL.md': 'You triage new issues for the team.',
    '/bots/scout/MEMORY.md': '- The release branch is cut on Mondays.'
  }
  const fs = { readText: async (path: string) => files[path.replaceAll('\\', '/')] ?? null }
  const render = (provider: string, sessionId: string, resumed: boolean) =>
    botSessionInstructions(
      { launched: () => {}, linkedSkillsLaunched: () => {} },
      [
        {
          id: 'bot-1',
          name: 'Scout',
          agent: 'claude',
          folderWorkspaceId: 'home',
          choices: { codeWork: 'workers', questions: 'needs-you' }
        }
      ],
      {
        sessionId,
        provider,
        instructionsKey: resumed ? `key-${sessionId}` : undefined,
        forkedFrom: undefined,
        location: { workspaceId: folderWorkspaceKey('home') },
        providerHandleChain: resumed ? [{ nativeId: `provider-${sessionId}` }] : [],
        instructionsEachStart: false
      },
      '/bots/scout',
      '## Linked skills\n\n- /bots/scout/.linked/skills/release',
      fs
    )

  for (const provider of ['claude', 'codex', 'grok', 'antigravity']) {
    it(`is byte-identical for every chat and turn of one bot on ${provider}`, async () => {
      const first = await render(provider, 'chat-one', false)
      expect(first).toContain('You triage new issues for the team.')
      for (const [sessionId, resumed] of [
        ['chat-one', true],
        ['chat-two', false],
        ['chat-two', true]
      ] as const) {
        expect(await render(provider, sessionId, resumed)).toBe(first)
      }
    })
  }

  it('changes only when what it includes changes', async () => {
    const before = await render('claude', 'chat-one', false)
    files['/bots/scout/MEMORY.md'] = '- The release branch is cut on Tuesdays.'
    expect(await render('claude', 'chat-one', true)).not.toBe(before)
  })
})
