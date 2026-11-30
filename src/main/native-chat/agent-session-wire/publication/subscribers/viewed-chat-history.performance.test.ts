// #52427: the record of chats shown since the host started kept every chat ever opened. Guards that it follows
// open tabs, and that its pruning stays linear, at N and 10N chats opened and closed.
import { describe, expect, it } from 'vitest'
import { ViewedChatHistory } from './viewed-chat-history'

function churn(chats: number, openTabs: number): { size: number; checks: number } {
  let checks = 0
  // Only the last `openTabs` chats keep their tabs open; every earlier one was closed.
  const history = new ViewedChatHistory((id) => {
    checks += 1
    return Number(id) >= chats - openTabs
  }, [])
  for (let id = 0; id < chats; id += 1) {
    history.note(String(id))
  }
  for (let id = chats - openTabs; id < chats; id += 1) {
    expect(history.has(String(id))).toBe(true)
  }
  expect(history.has('0')).toBe(false)
  return { size: history.size, checks }
}

describe('ViewedChatHistory', () => {
  it('stays bounded by open tabs and costs linear work as chats are opened and closed', () => {
    const small = churn(1_000, 20)
    const large = churn(10_000, 20)
    expect(small.size).toBeLessThanOrEqual(64)
    expect(large.size).toBeLessThanOrEqual(64)
    expect(large.checks).toBeLessThanOrEqual(small.checks * 12)
  })
})
