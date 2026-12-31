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
    expect(grant.dialog.detail).toContain('Command: node app.js')
  })

  it('asks for a program grant with the dialog alone, naming its command and hosts', async () => {
    const wide = { ...ask, allowedHosts: ['api.svc.test', 'uploads.svc.test'] }
    const run = { ...program, command: 'node -e "fetch(process.argv[1])" https://api.svc.test' }
    const [grant] = await prompts(untranslated, (deps) =>
      approveApiKeyGrant(deps, wide, terminalAgent, audited, run)
    )
    // Null: decideAgentSecretUse never prompts Touch ID, whose one line can't show the command.
    expect(grant.touchIdReason).toBeNull()
    expect(grant.dialog.buttons).toEqual(['Deny', 'Allow'])
    expect(grant.dialog.detail).toContain(`Command: ${run.command}`)
    expect(grant.dialog.detail).toContain('api.svc.test, uploads.svc.test')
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
      null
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
    expect(uncounted.touchIdReason).toBe('<apiKeyApproval.request.touchIdUncounted>')
    expect(uncounted.dialog.detail).toContain('<apiKeyApproval.uncounted>')
  })

  it('does not call a use Orca could not count past the daily limit', async () => {
    const allowBot = {
      ...terminalAgent,
      bot: { kind: 'bot' as const, botId: 'bot-1', name: 'Bot' }
    }
    const botAudit = { kind: 'bot' as const, id: 'bot-1', verified: true }
    const uncountable = async (deps: ApiKeyAgentDeps) => {
      deps.store.countUse = async () => ({ ok: false, reason: 'unavailable', message: 'disk full' })
      return approveApiKeyUse(deps, ENTRIES[2], allowBot, botAudit, request)
    }
    const [asked] = await prompts(untranslated, uncountable)
    expect(asked.touchIdReason).toContain("could not count today's uses")
    expect(asked.touchIdReason).not.toContain('daily limit')

    for (const reason of ['declined', 'unavailable'] as const) {
      const { deps } = setup({ allowed: false, reason })
      const refused = await uncountable(deps)
      expect(refused).toMatchObject({ allowed: false, status: 'denied' })
      const detail = refused.allowed ? '' : refused.detail
      expect(detail).toContain("could not count today's uses of ALLOW")
      expect(detail).not.toMatch(/daily limit|Past it|tomorrow|raise the limit/)
    }
  })
})
