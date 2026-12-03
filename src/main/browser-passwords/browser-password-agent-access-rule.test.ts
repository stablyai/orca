import { describe, expect, it } from 'vitest'
import { readBrowserPasswordAgentAccess } from '../../shared/browser/passwords/browser-password-agent-access'
import { LOCAL_CLI_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'
import {
  browserPasswordAgentAuditCaller,
  chooseBrowserPasswordEntryForAgent,
  decideBrowserPasswordAgentAccess
} from './browser-password-agent-access-rule'

const ORIGIN = 'https://login.example.test'
const allow = (...botIds: string[]) => ({
  mode: 'allow' as const,
  callers: botIds.map((botId) => ({ kind: 'bot' as const, botId }))
})
const entry = (id: string, username: string, never = false) => ({
  id,
  origin: ORIGIN,
  username,
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  ...(never ? { agentAccess: { mode: 'never' as const } } : {})
})

describe('decideBrowserPasswordAgentAccess', () => {
  const verifiedBot = browserPasswordAgentAuditCaller(LOCAL_CLI_RPC_CALLER, undefined, {
    kind: 'bot',
    botId: 'bot-1'
  })

  it('asks when the entry has no setting or says ask', () => {
    expect(decideBrowserPasswordAgentAccess(undefined, verifiedBot)).toBe('ask')
    expect(decideBrowserPasswordAgentAccess({ mode: 'ask' }, verifiedBot)).toBe('ask')
  })

  it('allows only a verified bot on the list', () => {
    expect(decideBrowserPasswordAgentAccess(allow('bot-1'), verifiedBot)).toBe('allow')
    const otherBot = browserPasswordAgentAuditCaller(undefined, undefined, {
      kind: 'bot',
      botId: 'bot-2'
    })
    expect(decideBrowserPasswordAgentAccess(allow('bot-1'), otherBot)).toBe('ask')
  })

  it('asks self-reported callers even when their id is listed', () => {
    const session = browserPasswordAgentAuditCaller(LOCAL_CLI_RPC_CALLER, 'sess-1', {
      kind: 'owner'
    })
    expect(session).toEqual({ kind: 'agent-session', id: 'sess-1', verified: false })
    expect(decideBrowserPasswordAgentAccess(allow('sess-1'), session)).toBe('ask')
    const forged = { kind: 'bot' as const, id: 'bot-1', verified: false }
    expect(decideBrowserPasswordAgentAccess(allow('bot-1'), forged)).toBe('ask')
  })

  it('asks a deleted bot: its token names no bot, so it has no id to match', () => {
    const ended = browserPasswordAgentAuditCaller(undefined, undefined, { kind: 'ended' })
    expect(ended).toEqual({ kind: 'bot', id: null, verified: false })
    expect(decideBrowserPasswordAgentAccess(allow('bot-1'), ended)).toBe('ask')
  })

  it('never wins over everything', () => {
    expect(decideBrowserPasswordAgentAccess({ mode: 'never' }, verifiedBot)).toBe('never')
  })
})

describe('chooseBrowserPasswordEntryForAgent', () => {
  it('hides never entries from the choice, and names one when it is the one asked for', () => {
    const entries = [entry('e1', 'alice', true), entry('e2', 'bob')]
    expect(chooseBrowserPasswordEntryForAgent(ORIGIN, entries, {})).toMatchObject({
      kind: 'one',
      entry: { id: 'e2' }
    })
    expect(chooseBrowserPasswordEntryForAgent(ORIGIN, entries, { entryId: 'e1' })).toEqual({
      kind: 'off',
      entryId: 'e1'
    })
    expect(chooseBrowserPasswordEntryForAgent(ORIGIN, entries, { username: 'alice' })).toEqual({
      kind: 'off',
      entryId: 'e1'
    })
    expect(chooseBrowserPasswordEntryForAgent(ORIGIN, entries, { entryId: 'nope' })).toMatchObject({
      kind: 'none'
    })
  })
})

describe('readBrowserPasswordAgentAccess', () => {
  it('accepts the three modes and drops duplicate bots', () => {
    expect(readBrowserPasswordAgentAccess({ mode: 'never' })).toEqual({ mode: 'never' })
    expect(readBrowserPasswordAgentAccess(allow('b', 'b', 'c'))).toEqual(allow('b', 'c'))
  })

  it('refuses callers main cannot verify and malformed values', () => {
    expect(
      readBrowserPasswordAgentAccess({ mode: 'allow', callers: [{ kind: 'terminal', id: 't' }] })
    ).toBeNull()
    expect(readBrowserPasswordAgentAccess({ mode: 'allow' })).toBeNull()
    expect(readBrowserPasswordAgentAccess({ mode: 'sometimes' })).toBeNull()
    expect(readBrowserPasswordAgentAccess('never')).toBeNull()
    const many = allow(...Array.from({ length: 33 }, (_, i) => `b${i}`))
    expect(readBrowserPasswordAgentAccess(many)).toBeNull()
  })
})
