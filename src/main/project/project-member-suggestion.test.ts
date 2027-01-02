import { describe, expect, it } from 'vitest'
import type { Project } from '#shared/project/project-types'
import { suggestProjectMembers } from './project-member-suggestion'

function makeMultiRepoProject(): Project {
  return {
    id: 'proj-1',
    displayName: 'Platform',
    badgeColor: '#000000',
    sourceRepoIds: ['repo-web', 'repo-api', 'repo-infra'],
    createdAt: 1,
    updatedAt: 1,
    members: [
      { id: 'mem-web', displayName: 'frontend-web', kind: 'git', relativePath: 'apps/web' },
      { id: 'mem-api', displayName: 'billing-api', kind: 'git', relativePath: 'services/billing' },
      {
        id: 'mem-infra',
        displayName: 'terraform-infra',
        kind: 'git',
        relativePath: 'infra/terraform'
      },
      { id: 'mem-docs', displayName: 'notes', kind: 'folder', relativePath: 'docs' }
    ]
  }
}

describe('suggestProjectMembers', () => {
  it('returns the AI selection from the first valid sidecar candidate and preserves required member', async () => {
    const project = makeMultiRepoProject()
    const tried: string[] = []
    const result = await suggestProjectMembers(
      {
        listProjects: () => [project],
        runPredictor: async (candidate) => {
          tried.push(candidate.agentId)
          if (candidate.agentId === 'claude') {
            return { kind: 'unavailable' }
          }
          if (candidate.agentId === 'codex') {
            return { kind: 'ok', output: 'not json at all', model: 'gpt-5.4-mini' }
          }
          return {
            kind: 'ok',
            model: 'hydrogen-low',
            output: '{"selectedIds":["mem-api"],"reason":"Billing API change"}'
          }
        }
      },
      {
        projectId: 'proj-1',
        requiredMemberId: 'mem-web',
        prompt: 'Update Stripe invoice webhook handling'
      }
    )

    expect(tried).toEqual(['claude', 'codex', 'antigravity'])
    expect(result).toEqual({
      available: true,
      selectedGitMemberIds: ['mem-web', 'mem-api'],
      agentId: 'antigravity',
      model: 'hydrogen-low',
      reason: 'Billing API change'
    })
  })

  it('reports unavailable when no AI predictor model is available', async () => {
    const project = makeMultiRepoProject()
    const result = await suggestProjectMembers(
      {
        listProjects: () => [project],
        runPredictor: async () => ({ kind: 'unavailable' })
      },
      {
        projectId: 'proj-1',
        requiredMemberId: 'mem-web',
        prompt: 'Rotate AWS bucket policy in terraform-infra'
      }
    )

    expect(result).toEqual({ available: false })
  })

  it('uses gemini-decision-2 Decisions API when a Gemini API key is configured', async () => {
    const project = makeMultiRepoProject()
    const requests: { url: string; body: unknown }[] = []
    const result = await suggestProjectMembers(
      {
        listProjects: () => [project],
        readGeminiApiKey: async () => 'test-gemini-key',
        fetchDecision: async (input, init) => {
          requests.push({
            url: String(input),
            body: JSON.parse(String(init?.body))
          })
          return new Response(
            JSON.stringify({
              answers: {
                'mem-api': { type: 'noul', noul: 0.91, confidence: 0.91 },
                'mem-infra': { type: 'noul', noul: 0.08, confidence: 0.92 }
              }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
      },
      {
        projectId: 'proj-1',
        requiredMemberId: 'mem-web',
        prompt: 'Update Stripe invoice webhook handling'
      }
    )

    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/decisions')
    expect(requests[0]?.body).toMatchObject({ model: 'gemini-decision-2' })
    expect(result).toEqual({
      available: true,
      selectedGitMemberIds: ['mem-web', 'mem-api'],
      agentId: 'gemini',
      model: 'gemini-decision-2'
    })
  })

  it('rejects incomplete Gemini decision responses instead of dropping optional repos', async () => {
    const project = makeMultiRepoProject()
    const fallbackTried: string[] = []
    const result = await suggestProjectMembers(
      {
        listProjects: () => [project],
        readGeminiApiKey: async () => 'test-gemini-key',
        fetchDecision: async () =>
          new Response(JSON.stringify({ answers: {} }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          }),
        runPredictor: async (candidate) => {
          fallbackTried.push(candidate.agentId)
          return { kind: 'unavailable' }
        }
      },
      {
        projectId: 'proj-1',
        requiredMemberId: 'mem-web',
        prompt: 'Update Stripe invoice webhook handling'
      }
    )

    expect(fallbackTried.length).toBeGreaterThan(0)
    expect(result).toEqual({ available: false })
  })

  it('keeps root-only selection when Gemini returns valid negative decisions for all optional repos', async () => {
    const project = makeMultiRepoProject()
    const result = await suggestProjectMembers(
      {
        listProjects: () => [project],
        readGeminiApiKey: async () => 'test-gemini-key',
        fetchDecision: async () =>
          new Response(
            JSON.stringify({
              answers: {
                'mem-api': { type: 'noul', noul: 0.1 },
                'mem-infra': { type: 'noul', noul: 0.05 }
              }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
      },
      {
        projectId: 'proj-1',
        requiredMemberId: 'mem-web',
        prompt: 'Update web copy in frontend-web only'
      }
    )

    expect(result).toEqual({
      available: true,
      selectedGitMemberIds: ['mem-web'],
      agentId: 'gemini',
      model: 'gemini-decision-2'
    })
  })

  it('stops fallback candidates when the shared request deadline expires', async () => {
    const project = makeMultiRepoProject()
    const tried: string[] = []
    const result = await suggestProjectMembers(
      {
        listProjects: () => [project],
        requestTimeoutMs: 25,
        runPredictor: async (candidate, _prompt, signal) => {
          tried.push(candidate.agentId)
          await new Promise<void>((resolve) => {
            if (signal?.aborted) {
              resolve()
              return
            }
            signal?.addEventListener('abort', () => resolve(), { once: true })
          })
          return { kind: 'cancelled' }
        }
      },
      {
        projectId: 'proj-1',
        requiredMemberId: 'mem-web',
        prompt: 'Update Stripe invoice webhook handling'
      }
    )

    expect(tried).toEqual(['claude'])
    expect(result).toEqual({ available: false })
  })

  it('short-circuits without invoking predictors when no task context is supplied', async () => {
    const project = makeMultiRepoProject()
    let calls = 0
    const result = await suggestProjectMembers(
      {
        listProjects: () => [project],
        runPredictor: async () => {
          calls += 1
          return { kind: 'ok', output: '{"selectedIds":["mem-web"]}' }
        }
      },
      {
        projectId: 'proj-1',
        requiredMemberId: 'mem-web'
      }
    )

    expect(calls).toBe(0)
    expect(result).toEqual({ available: false })
  })
})
