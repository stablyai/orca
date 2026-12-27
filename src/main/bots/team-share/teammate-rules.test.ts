// Bounds what teammate-rules.ts admits across every registered RPC method.

import { describe, expect, it } from 'vitest'
import { loadAllRpcMethods } from '../../runtime/rpc/methods/rpc-method-registry'
import { denyRpcMethodForCaller } from '../../runtime/rpc/callers/rpc-caller-scope'
import {
  TEAMMATE_ACCOUNT_WIDE,
  TEAMMATE_SHARED_AGENT_ONLY,
  teammateMethodClass
} from './teammate-rules'
import { teammateBrowserBucket } from './teammate-browser-methods'

const ALL_RPC_METHODS = await loadAllRpcMethods()

describe('the workspace tier’s method table', () => {
  it('refuses moving a chat to a workspace-tier teammate: only the owner moves chats', () => {
    const teammate = {
      kind: 'bot-share',
      botId: 'bot-1',
      accountId: 'acct-1',
      workspaceTier: true
    } as const
    expect(
      denyRpcMethodForCaller(teammate, 'agentSession.move', 'workspace', 'not-shared')
    ).toMatch(/not available to a shared agent's teammates/)
  })

  it('admits no settings, accounts, skills, host, pairing or desktop method beyond today’s share', () => {
    const admittedAdmin = ALL_RPC_METHODS.filter(
      (method) =>
        teammateMethodClass(method.name) !== 'refused' &&
        method.share === 'not-shared' &&
        method.permission !== 'workspace' &&
        method.permission !== 'device-self'
    ).map((method) => method.name)
    // A teammate's own pages send their network through the host, bound to their own lease; the
    // shared agent's connector links and sign-ins are held to that agent; their port forwards reach
    // only the simulator ports their own attach answered (teammate-emulator-forwards.ts).
    expect(admittedAdmin.filter((name) => !TEAMMATE_SHARED_AGENT_ONLY.has(name)).sort()).toEqual([
      'network.browserTunnel',
      'network.portForward'
    ])
  })

  it('marks every agent method a teammate can reach shared-agent-only or account-wide, once', () => {
    const reachable = ALL_RPC_METHODS.filter(
      (method) =>
        /^(bots|google|webhooks)\./.test(method.name) &&
        (teammateMethodClass(method.name) !== 'refused' || method.share !== 'not-shared')
    ).map((method) => method.name)
    const marked = (name: string) =>
      Number(TEAMMATE_SHARED_AGENT_ONLY.has(name)) + Number(TEAMMATE_ACCOUNT_WIDE.has(name))
    expect(
      reachable.filter((name) => marked(name) !== 1),
      'mark these'
    ).toEqual([])
    const registered = new Set<string>(ALL_RPC_METHODS.map((method) => method.name))
    expect(
      [...TEAMMATE_SHARED_AGENT_ONLY, ...TEAMMATE_ACCOUNT_WIDE].filter(
        (name) => !registered.has(name) || marked(name) !== 1
      )
    ).toEqual([])
  })
})

describe('a teammate’s browser methods', () => {
  it('refuses a browser method the table does not name', () => {
    expect(teammateBrowserBucket('browser.notYetBucketed')).toBe('refused')
    expect(teammateBrowserBucket('terminal.list')).toBeUndefined()
  })
})
