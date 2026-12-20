import { describe, expect, it } from 'vitest'
import {
  beginChatCallTokenRequest,
  bindChatCallTokenToPty,
  endChatCallToken,
  endChatCallTokensForPty,
  issueChatCallToken,
  sharedToolProcessCaller
} from './shared-tool-process-callers'

const CHAT = {
  ORCA_AGENT_SESSION_ID: 'chat-call-a',
  ORCA_BOT_TOOLS_TOKEN: 'bot-a-secret'
}

describe('chat call tokens', () => {
  it('names the chat until its call ends, and nothing else ever does', () => {
    const token = issueChatCallToken('chat-call-a', CHAT)
    expect(sharedToolProcessCaller(token)).toEqual(CHAT)
    // A token no call was issued names no one.
    expect(sharedToolProcessCaller(`${token}x`)).toBeNull()
    expect(sharedToolProcessCaller('invented')).toBeNull()

    endChatCallToken('chat-call-a', token)
    expect(sharedToolProcessCaller(token)).toBeNull()
  })

  it("a new call's token ends the last one, which can no longer end the new one", () => {
    const first = issueChatCallToken('chat-call-b', CHAT)
    const second = issueChatCallToken('chat-call-b', CHAT)
    expect(second).not.toBe(first)
    expect(sharedToolProcessCaller(first)).toBeNull()

    endChatCallToken('chat-call-b', first)
    expect(sharedToolProcessCaller(second)).toEqual(CHAT)

    endChatCallToken('chat-call-b', second)
    expect(sharedToolProcessCaller(second)).toBeNull()
  })

  it("keeps a copy of the caller, so a later change to the chat's own env never leaks in", () => {
    const caller: Record<string, string> = {
      ORCA_AGENT_SESSION_ID: 'chat-call-c'
    }
    const token = issueChatCallToken('chat-call-c', caller)
    caller.ORCA_AGENT_SESSION_ID = 'someone-else'
    expect(sharedToolProcessCaller(token)).toEqual({
      ORCA_AGENT_SESSION_ID: 'chat-call-c'
    })
    endChatCallToken('chat-call-c')
    expect(sharedToolProcessCaller(token)).toBeNull()
  })

  it('retires a chat call token on host PTY teardown even without a renderer revoke RPC', () => {
    const token = issueChatCallToken('chat-call-pty', CHAT)
    expect(bindChatCallTokenToPty('pty-voice-1', token)).toBe(true)
    expect(sharedToolProcessCaller(token)).toEqual(CHAT)

    endChatCallTokensForPty('pty-voice-1')
    expect(sharedToolProcessCaller(token)).toBeNull()
  })

  it('never lets a superseded late issuance replace or revoke a newer call token', () => {
    const firstSeq = beginChatCallTokenRequest('chat-call-race')
    const secondSeq = beginChatCallTokenRequest('chat-call-race')

    const secondToken = issueChatCallToken('chat-call-race', CHAT, secondSeq)
    expect(secondToken).not.toBeNull()
    const lateFirst = issueChatCallToken('chat-call-race', CHAT, firstSeq)
    expect(lateFirst).toBeNull()
    expect(sharedToolProcessCaller(secondToken!)).toEqual(CHAT)

    endChatCallToken('chat-call-race', secondToken!)
    expect(sharedToolProcessCaller(secondToken!)).toBeNull()
  })
})
