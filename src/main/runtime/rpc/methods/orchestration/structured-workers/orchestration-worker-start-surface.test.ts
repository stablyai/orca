import { describe, expect, it } from 'vitest'
import {
  decideWorkerStartMode,
  readWorkerStartModeSettings
} from './orchestration-worker-start-mode'
import { WorkerStartParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import type { AgentCopy } from '../../../../../../shared/agent-launch/catalog/tui-agent'

// The shape of a real profile: new tabs open as terminals, no agent keeps its own choice, and a
// Code Mode copy set to CLI by following that default (Settings stores no value equal to it).
const CODE_MODE: AgentCopy = {
  id: 'claude.code-mode',
  name: 'Code Mode',
  agent: 'claude',
  command: '/usr/local/bin/claude-wrapper',
  args: '',
  env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' }
}
const CHATTY: AgentCopy = { id: 'claude.chatty', name: 'Chatty', agent: 'claude', chat: true }

function modeFor(
  params: { agent: string; surface?: 'chat' | 'terminal' },
  chatLineage: boolean,
  settings: Record<string, unknown> = {}
) {
  const runtime = {
    requireStore: () => ({
      getSettings: () => ({
        agentDefaultSurface: 'terminal' as const,
        agentLaunchChoices: {},
        agentCopies: [CODE_MODE, CHATTY],
        ...settings
      })
    })
  }
  return decideWorkerStartMode({
    params,
    settings: readWorkerStartModeSettings(runtime, params.agent),
    chatLineage
  })
}

describe('worker-start surface', () => {
  it('starts an agent copy set to CLI in a terminal, in a chat lineage too', () => {
    const inLineage = modeFor({ agent: 'claude.code-mode' }, true)
    expect(inLineage).toMatchObject({
      mode: 'terminal',
      preferred: 'terminal',
      reason: 'user_default'
    })
    expect(inLineage.detail).toContain('claude.code-mode')
    expect(modeFor({ agent: 'claude.code-mode' }, false)).toMatchObject({ mode: 'terminal' })
    // Its own CLI choice beats a Chat default too.
    const ownCli = { agentDefaultSurface: 'chat', agentCopies: [{ ...CODE_MODE, chat: false }] }
    expect(modeFor({ agent: 'claude.code-mode' }, true, ownCli)).toMatchObject({
      mode: 'terminal'
    })
  })

  it('starts an agent copy set to Chat as a chat, with or without a lineage', () => {
    expect(modeFor({ agent: 'claude.chatty' }, true)).toMatchObject({
      mode: 'structured',
      reason: 'chat_lineage'
    })
    expect(modeFor({ agent: 'claude.chatty' }, false)).toMatchObject({
      mode: 'structured',
      reason: 'user_default'
    })
  })

  it('takes an explicit --surface over the copy, the agent and the lineage', () => {
    for (const lineage of [true, false]) {
      expect(modeFor({ agent: 'claude.code-mode', surface: 'chat' }, lineage)).toMatchObject({
        mode: 'structured',
        preferred: 'structured',
        reason: 'requested'
      })
      expect(modeFor({ agent: 'claude.chatty', surface: 'terminal' }, lineage)).toMatchObject({
        mode: 'terminal',
        reason: 'requested'
      })
      expect(modeFor({ agent: 'claude', surface: 'terminal' }, lineage)).toMatchObject({
        mode: 'terminal',
        reason: 'requested'
      })
    }
  })

  it('leaves a built-in agent as it was: a lineage starts it as a chat, whatever its setting', () => {
    const ownCli = { nativeChatProviders: { claude: false } }
    expect(modeFor({ agent: 'claude' }, true)).toMatchObject({
      mode: 'structured',
      reason: 'chat_lineage'
    })
    expect(modeFor({ agent: 'claude' }, true, ownCli)).toMatchObject({ mode: 'structured' })
    expect(modeFor({ agent: 'claude' }, false)).toMatchObject({
      mode: 'terminal',
      reason: 'user_default'
    })
  })

  it('refuses --surface beside --terminal, whose terminal keeps its own surface', () => {
    const base = { spec: 'w', from: 'term_coordinator' }
    expect(
      WorkerStartParams.safeParse({ ...base, agent: 'claude', surface: 'terminal' }).success
    ).toBe(true)
    const reused = WorkerStartParams.safeParse({ ...base, terminal: 'term_x', surface: 'chat' })
    expect(reused.success).toBe(false)
    expect(WorkerStartParams.safeParse({ ...base, agent: 'claude', surface: 'cli' }).success).toBe(
      false
    )
  })

  it('refuses --surface chat beside --on, whose remote worker starts in a terminal', () => {
    const base = { spec: 'w', from: 'term_coordinator', agent: 'claude', on: 'server-a' }
    const chat = WorkerStartParams.safeParse({ ...base, surface: 'chat' })
    expect(chat.success).toBe(false)
    expect(chat.error?.issues[0]?.message).toMatch(/--surface chat can't be combined with --on/)
    expect(WorkerStartParams.safeParse({ ...base, surface: 'terminal' }).success).toBe(true)
    expect(WorkerStartParams.safeParse(base).success).toBe(true)
  })
})
