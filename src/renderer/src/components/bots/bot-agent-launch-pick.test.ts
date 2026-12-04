import { describe, expect, it } from 'vitest'
import { resolveBotAgentLaunchPick } from './bot-agent-launch-pick'

describe('resolveBotAgentLaunchPick', () => {
  it('defers tab-only switch to another agent when commitAgentOnTab is false and commits when true', () => {
    expect(
      resolveBotAgentLaunchPick({
        agent: 'antigravity',
        draft: undefined,
        currentAgent: 'claude',
        carriedPermission: 'accept-edits',
        commitAgentOnTab: false
      })
    ).toBeNull()

    expect(
      resolveBotAgentLaunchPick({
        agent: 'antigravity',
        draft: undefined,
        currentAgent: 'claude',
        carriedPermission: 'accept-edits',
        commitAgentOnTab: true
      })
    ).toEqual({
      agent: 'antigravity',
      permissionMode: 'accept-edits'
    })

    // Drops carried permission when the target agent does not offer that mode.
    expect(
      resolveBotAgentLaunchPick({
        agent: 'codex',
        draft: undefined,
        currentAgent: 'claude',
        carriedPermission: 'accept-edits',
        commitAgentOnTab: true
      })
    ).toEqual({
      agent: 'codex'
    })
  })

  it('commits atomically with model and options when draft is provided even with commitAgentOnTab false', () => {
    expect(
      resolveBotAgentLaunchPick({
        agent: 'antigravity',
        draft: {
          agent: 'antigravity',
          surface: 'chat',
          choices: {
            model: 'gemini-4-hydrogen',
            options: { effort: 'high' }
          }
        },
        currentAgent: 'claude',
        commitAgentOnTab: false
      })
    ).toEqual({
      agent: 'antigravity',
      launch: {
        model: 'gemini-4-hydrogen',
        options: { effort: 'high' }
      }
    })
  })

  it('updates launch on same-agent model pick, ignores same-agent tab pick, and rejects non-bot agents', () => {
    expect(
      resolveBotAgentLaunchPick({
        agent: 'claude',
        draft: {
          agent: 'claude',
          surface: 'chat',
          choices: {
            model: 'claude-sonnet-4-6',
            options: { effort: 'medium' },
            permissionMode: 'auto'
          }
        },
        currentAgent: 'claude',
        commitAgentOnTab: false
      })
    ).toEqual({
      agent: 'claude',
      launch: {
        model: 'claude-sonnet-4-6',
        options: { effort: 'medium' }
      },
      permissionMode: 'auto'
    })

    expect(
      resolveBotAgentLaunchPick({
        agent: 'claude',
        draft: undefined,
        currentAgent: 'claude',
        commitAgentOnTab: true
      })
    ).toBeNull()

    expect(
      resolveBotAgentLaunchPick({
        agent: 'aider',
        draft: {
          agent: 'aider',
          surface: 'chat',
          choices: { model: 'gpt-4o', options: {} }
        },
        currentAgent: 'claude',
        commitAgentOnTab: true
      })
    ).toBeNull()
  })
})
