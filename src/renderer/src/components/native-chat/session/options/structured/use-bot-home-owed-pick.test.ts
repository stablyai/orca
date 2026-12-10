// @vitest-environment happy-dom
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { clearNativeChatComposerDraftsForTests } from '../../../drafts/native-chat-draft-reset'
import { hydrateNativeChatComposerDrafts } from '../../../drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../../../drafts/native-chat-composer-draft-storage'
import { readNativeChatComposerDraft } from '../../../drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '../../../drafts/native-chat-draft-scope'
import { botHomeOwedPick, useBotHomeOwedPick } from './use-bot-home-owed-pick'

const bot: NonNullable<Parameters<typeof botHomeOwedPick>[0]> = {
  agent: 'claude',
  chatAgent: 'codex',
  chatSessionId: 'home-1',
  launch: { model: 'opus' },
  permissionMode: undefined
}

describe('the pick a bot Home Chat is owed', () => {
  it('names the bot’s agent and model while the Home still runs the agent it was recorded for', () => {
    expect(botHomeOwedPick(bot, 'home-1', 'codex')).toEqual({
      agent: 'claude',
      options: { model: 'opus' },
      pickedFromAgent: 'codex'
    })
  })

  it('leaves a chat alone once it runs another agent than its Home was recorded for', () => {
    expect(botHomeOwedPick(bot, 'home-1', 'gemini')).toBeNull()
  })

  it('leaves side chats and a chat already on the bot’s agent alone', () => {
    expect(botHomeOwedPick(bot, 'thread-1', 'codex')).toBeNull()
    expect(botHomeOwedPick({ ...bot, chatAgent: 'claude' }, 'home-1', 'claude')).toBeNull()
  })
})

describe('the composer’s agent pick for a bot Home Chat', () => {
  const picked = (id: string) =>
    readNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(id)).targetSelection?.agent

  beforeEach(async () => {
    clearNativeChatComposerDraftsForTests()
    setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
    await hydrateNativeChatComposerDrafts()
  })

  it('shows the bot’s new agent, and drops it when Settings moves back before it ran', async () => {
    const { rerender } = renderHook(({ b }) => useBotHomeOwedPick(b, 'home-2', 'codex'), {
      initialProps: { b: { ...bot, chatSessionId: 'home-2' } }
    })
    await waitFor(() => expect(picked('home-2')).toBe('claude'))
    rerender({ b: { ...bot, chatSessionId: 'home-2', agent: 'codex' } })
    await waitFor(() => expect(picked('home-2')).toBeUndefined())
  })
})
