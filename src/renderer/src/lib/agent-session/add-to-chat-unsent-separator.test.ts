import { afterEach, describe, expect, it, vi } from 'vitest'
import { TUI_AGENT_CONFIG } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { withQuoteAppended } from '@/components/native-chat/drafts/native-chat-selection-quote-draft'
import { newTabLaunchPromptText } from './launch/new-tab/new-tab-launch-prompt-text'
import { planLaunchAgentStartupPrompt } from './launch/prompt/launch-agent-startup-prompt-plan'
import { sendMessageToAgent } from './messaging/agent-message-send'

const delivery = vi.hoisted(() => {
  const pasted: { prompt: string; submit: boolean }[] = []
  return { pasted }
})

vi.mock('./messaging/terminal/active-agent-note-send-delivery', () => ({
  sendPromptWithGuardedPasteAndEnter: async (
    _target: unknown,
    _terminal: unknown,
    prompt: string,
    options: { submit: boolean }
  ) => {
    delivery.pasted.push({ prompt, submit: options.submit })
    return { status: 'sent' }
  },
  sendPromptWithLegacyCombinedSend: async () => ({ status: 'sent' })
}))
vi.mock('./messaging/running-agent-targets', () => ({ terminalPaneSendRefusal: () => null }))
vi.mock('./messaging/terminal/active-agent-note-target', () => ({
  findActiveRuntimeTerminal: async () => ({ handle: 'terminal-1' }),
  getActiveTerminalNoteTarget: () => null
}))

const REFERENCE = '@a.ts '

afterEach(() => {
  delivery.pasted.length = 0
})

/** Final text each Add to chat route leaves for the user to type after. */
async function terminalAgentInput(prompt: string, submit: boolean): Promise<string | undefined> {
  await sendMessageToAgent({
    worktreeId: 'repo::/tmp/repo',
    target: { kind: 'terminal', tabId: 'tab-1', leafId: 'leaf-1' },
    prompt,
    submit
  })
  return delivery.pasted.at(-1)?.prompt
}

function newAgentDraft(agent: TuiAgent, prompt: string): string | undefined {
  const text = newTabLaunchPromptText(prompt, 'draft')
  const plan = planLaunchAgentStartupPrompt({
    base: { agent, cmdOverrides: {}, agentArgs: null, platform: 'darwin', shell: 'posix' },
    prompt: text,
    promptDelivery: 'draft',
    isFollowupPath: TUI_AGENT_CONFIG[agent].promptInjectionMode === 'stdin-after-start',
    keepDraftTrailingSpace: true
  })
  if (plan.pasteDraftAfterLaunch !== null) {
    return plan.pasteDraftAfterLaunch
  }
  const envVar = TUI_AGENT_CONFIG[agent].draftPromptEnvVar
  if (envVar) {
    return plan.startupPlan?.env?.[envVar]
  }
  // POSIX single-quoted argv: the draft is the last quoted word of the launch line.
  return plan.startupPlan?.launchCommand.match(/'([^']*)'$/)?.[1]
}

const NEW_AGENTS: TuiAgent[] = [
  'claude',
  'openclaude',
  'pi',
  'omp',
  'codex',
  'kiro',
  'antigravity',
  'gemini',
  'opencode'
]

describe('Add to chat keeps the separator after an unsent reference', () => {
  const routes: [string, () => Promise<string | undefined> | string | undefined][] = [
    [
      'open Chat UI or terminal-as-chat composer',
      () => withQuoteAppended({ text: '' }, REFERENCE).text
    ],
    ['open terminal agent', () => terminalAgentInput(REFERENCE, false)],
    ...NEW_AGENTS.map((agent): [string, () => string | undefined] => [
      `New agent: ${agent}`,
      () => newAgentDraft(agent, REFERENCE)
    ])
  ]
  it.each(routes)('%s', async (_route, finalText) => {
    expect(await finalText()).toBe(REFERENCE)
  })

  it('still treats a blank draft as empty and still trims a sent prompt', async () => {
    expect(newTabLaunchPromptText('   ', 'draft')).toBe('')
    expect(await terminalAgentInput('   ', false)).toBeUndefined()
    expect(await terminalAgentInput(REFERENCE, true)).toBe('@a.ts')
    expect(newTabLaunchPromptText(REFERENCE, 'auto-submit')).toBe('@a.ts')
  })
})
