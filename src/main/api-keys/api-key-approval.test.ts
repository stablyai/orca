import { describe, expect, it } from 'vitest'
import {
  untranslated,
  type AgentSecretPrompt,
  type AgentSecretTranslate
} from '../agent-secrets/agent-secret-caller'
import type { ApiKeyAgentDeps } from './api-key-agent'
import { approveApiKeyGrant, approveApiKeyUse } from './api-key-approval'
import { ENTRIES, setup, terminalAgent } from './api-key-agent.test-fixtures'

/** A catalog lookup that gives back each line's id, so a test sees every line went through it. */
const idsOnly: AgentSecretTranslate = (key) => `<${key}>`

const ask = ENTRIES[0]
const audited = { kind: 'local-cli' as const, id: null, verified: false }
const request = { kind: 'request' as const, method: 'GET', target: 'https://api.svc.test/v1' }
const program = { kind: 'program' as const, program: 'node', command: 'node app.js' }

/** The prompt each call put to the person, worded through `translate`. */
async function prompts(
  translate: AgentSecretTranslate,
  ...calls: ((deps: ApiKeyAgentDeps) => Promise<unknown>)[]
): Promise<AgentSecretPrompt[]> {
  const asked: AgentSecretPrompt[] = []
  for (const call of calls) {
    const { deps, decide } = setup({ allowed: false, reason: 'declined' })
    deps.translate = translate
    await call(deps)
    asked.push(...decide.mock.calls.map(([prompt]) => prompt))
  }
  return asked
}

describe('the API key approval prompt', () => {
  it('fills the caller, key, request and command into the English text', async () => {
    const [use, grant] = await prompts(
      untranslated,
      (deps) => approveApiKeyUse(deps, ask, terminalAgent, audited, request),
      (deps) => approveApiKeyGrant(deps, ask, terminalAgent, audited, program)
    )
    expect(use.touchIdReason).toContain('send ASK with GET to https://api.svc.test/v1')
    expect(use.dialog.detail).toContain('Key: ASK (Svc)')
    expect(grant.touchIdReason).toContain('run node with ASK until it exits')
    expect(grant.dialog.detail).toContain('Command: node app.js')
  })

  it('takes every line from the localization catalog', async () => {
    const [use, grant] = await prompts(
      idsOnly,
      (deps) => approveApiKeyUse(deps, ask, terminalAgent, audited, request),
      (deps) => approveApiKeyGrant(deps, ask, terminalAgent, audited, program)
    )
    expect(use.dialog.buttons).toEqual(['<apiKeyApproval.deny>', '<apiKeyApproval.allow>'])
    expect([use.dialog.title, use.dialog.message, use.touchIdReason]).toEqual([
      '<apiKeyApproval.request.title>',
      '<apiKeyApproval.request.title>',
      '<apiKeyApproval.request.touchId>'
    ])
    expect(use.dialog.detail?.split('\n')).toEqual([
      '<apiKeyApproval.who>',
      '<apiKeyApproval.key>',
      '<apiKeyApproval.request.line>',
      '',
      '<apiKeyApproval.agentNeverSees>'
    ])
    expect([grant.dialog.title, grant.touchIdReason]).toEqual([
      '<apiKeyApproval.program.title>',
      '<apiKeyApproval.program.touchId>'
    ])
    expect(grant.dialog.detail?.split('\n')).toEqual([
      '<apiKeyApproval.who>',
      '<apiKeyApproval.key>',
      '<apiKeyApproval.program.command>',
      '<apiKeyApproval.program.reach>',
      '',
      '<apiKeyApproval.agentNeverSees>'
    ])
  })

  it('takes the past-limit lines from the catalog too', async () => {
    const bot = { ...terminalAgent, bot: { kind: 'bot' as const, botId: 'bot-1', name: 'Bot' } }
    const allow = ENTRIES[2]
    const pastLimit =
      (count: ApiKeyAgentDeps['store']['countUse']) => async (deps: ApiKeyAgentDeps) => {
        deps.store.countUse = count
        return approveApiKeyUse(
          deps,
          allow,
          bot,
          { kind: 'bot', id: 'bot-1', verified: true },
          request
        )
      }
    const [over, uncounted] = await prompts(
      idsOnly,
      pastLimit(async () => ({ ok: false, reason: 'over-limit', count: 3, limit: 3 })),
      pastLimit(async () => ({ ok: false, reason: 'unavailable', message: 'disk full' }))
    )
    expect(over.touchIdReason).toBe('<apiKeyApproval.request.touchIdPastLimit>')
    expect(over.dialog.detail).toContain('<apiKeyApproval.pastLimit>')
    expect(uncounted.dialog.detail).toContain('<apiKeyApproval.uncounted>')
  })
})
