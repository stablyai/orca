import { describe, expect, it } from 'vitest'
import { createDnrRequestState } from './request-state'
import { DnrEngine, type DnrEvaluateOptions, type DnrFrameCommit } from './engine'
import type { DnrRequestInfo } from './request-context'
import type { DnrRule, DnrRulesetSource } from './rule-compilation/rule-types'
import { buildDnrRuleset } from './rule-compilation/ruleset-builder'

const OLD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

type RulesetSpec = { source?: DnrRulesetSource; rules: Partial<DnrRule>[] }

function engineWith(extensions: Record<string, RulesetSpec[]>): DnrEngine {
  const engine = new DnrEngine()
  let installTime = 0
  for (const [extensionId, rulesets] of Object.entries(extensions)) {
    engine.setExtension(extensionId, { installTime: installTime++ })
    for (const spec of rulesets) {
      const source = spec.source ?? { kind: 'static', id: 'main', manifestIndex: 0 }
      const rules = spec.rules.map((rule, index) => ({
        id: index + 1,
        condition: {},
        action: { type: 'block' },
        ...rule
      }))
      const built = buildDnrRuleset(rules, { extensionId, source, invalidRules: 'error' })
      if (!built.ok) {
        throw new Error(built.error.message)
      }
      engine.setRuleset(extensionId, source, built.index)
    }
  }
  return engine
}

function request(url: string, overrides: Partial<DnrRequestInfo> = {}): DnrRequestInfo {
  return {
    url,
    method: 'GET',
    type: 'script',
    initiator: 'https://site.example',
    tabId: 1,
    ...overrides
  }
}

function outcome(engine: DnrEngine, info: DnrRequestInfo, options?: DnrEvaluateOptions): string[] {
  const result = engine.evaluateBeforeRequest(info, createDnrRequestState(), options)
  return result.actions.map(
    (action) =>
      `${action.type}:${action.rule.extensionId.slice(0, 1)}${action.rule.ruleId}${action.redirectUrl ? `>${action.redirectUrl}` : ''}`
  )
}

const ruleset = (...rules: Partial<DnrRule>[]): RulesetSpec[] => [{ rules }]

describe('conditions', () => {
  it('uses registrable domains for domainType; opaque initiators are third-party', () => {
    const engine = engineWith({
      [OLD]: ruleset(
        { condition: { urlFilter: 'first', domainType: 'firstParty' } },
        { condition: { urlFilter: 'third', domainType: 'thirdParty' } }
      )
    })
    const first = { initiator: 'https://www.example.co.uk' }
    expect(outcome(engine, request('https://cdn.example.co.uk/first', first))).toEqual(['block:a1'])
    expect(outcome(engine, request('https://cdn.example.co.uk/third', first))).toEqual([])
    expect(outcome(engine, request('https://other.co.uk/third', first))).toEqual(['block:a2'])
    // github.io is a private suffix, so two pages there are different sites.
    expect(
      outcome(engine, request('https://a.github.io/third', { initiator: 'https://b.github.io' }))
    ).toEqual(['block:a2'])
    expect(outcome(engine, request('https://x.example/third', { initiator: null }))).toEqual([
      'block:a2'
    ])
  })
})

describe('across extensions', () => {
  it('drops redirects without host access but keeps blocks', () => {
    const engine = engineWith({
      [OLD]: ruleset(
        {
          action: { type: 'redirect', redirect: { url: 'https://r.example/' } },
          condition: { urlFilter: 'r' }
        },
        {
          condition: { urlFilter: 'b' }
        }
      )
    })
    const withheld = { hostAccess: () => 'withheld' as const }
    const result = engine.evaluateBeforeRequest(
      request('https://x.example/r'),
      createDnrRequestState(),
      withheld
    )
    expect(result).toMatchObject({ actions: [], withheldExtensionIds: [OLD] })
    expect(outcome(engine, request('https://x.example/b'), withheld)).toEqual(['block:a2'])
  })
})

describe('frame commit', () => {
  const engine = engineWith({
    [OLD]: ruleset({
      action: { type: 'allowAllRequests' },
      condition: {
        urlFilter: 'frame',
        domainType: 'firstParty',
        resourceTypes: ['sub_frame'],
        // responseHeaders routes the rule to the headersReceived stage.
        responseHeaders: [{ header: 'content-type', values: ['text/html'] }]
      }
    })
  })
  const commit = (overrides: Partial<DnrFrameCommit> = {}): DnrFrameCommit => ({
    url: 'https://site.example/frame',
    isPost: false,
    parentOrigin: 'https://site.example',
    tabId: 1,
    responseHeaders: { 'content-type': 'text/html' },
    ...overrides
  })

  it('matches a first-party headersReceived allow rule for a same-site document', () => {
    expect(engine.evaluateFrameCommit(commit()).size).toBe(1)
  })

  it('keeps the committed-origin third-party verdict in the headersReceived stage', () => {
    expect(engine.evaluateFrameCommit(commit({ committedOrigin: 'null' })).size).toBe(0)
  })
})
