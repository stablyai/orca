import { describe, expect, it } from 'vitest'
import type { EngineContext, RunRequest, RunnerHost } from '../contracts'
import { withStepEnvironments } from './step-environment'

type RunEnvironment = NonNullable<RunRequest['environment']>

const environmentFor = (stepName: string): RunEnvironment => ({
  environment: stepName,
  connections: [],
  access: 'read-write',
  secrets: { [`${stepName}_KEY`]: stepName }
})

function setup() {
  const scopes: unknown[] = []
  const started: RunRequest[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial fake of only the members the wrapper reads
  const context = {
    workflows: {
      get: async () => ({ steps: [{ name: 'plan' }, { name: 'build' }, { name: 'review' }] })
    },
    environments: {
      resolveForStep: async (scope: { stepName: string }) => {
        scopes.push(scope)
        return scope.stepName === 'review' ? null : environmentFor(scope.stepName)
      }
    }
  } as unknown as EngineContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial fake of only the members the wrapper reads
  const runner = {
    start: async (request: RunRequest) => {
      started.push(request)
      return { id: 's', ticketId: request.ticket.id, workspacePath: null }
    }
  } as unknown as RunnerHost
  const request = (stepName: string, memberId?: string | null) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial fake of only the members the wrapper reads
    ({
      ticket: { id: 't1', workflowName: 'flow' },
      step: { name: stepName },
      claimNumber: 3,
      memberId
    }) as unknown as RunRequest
  return { wrapped: withStepEnvironments(context, runner), scopes, started, request }
}

describe('withStepEnvironments', () => {
  it('hands each step only its own environment and the host owner as member', async () => {
    const { wrapped, scopes, started, request } = setup()
    await wrapped.start(request('build', 'member-1'))
    await wrapped.start(request('review', 'member-1'))
    expect(scopes).toEqual([
      { ticketId: 't1', claimNumber: 3, stepIndex: 1, stepName: 'build', memberId: 'member-1' },
      { ticketId: 't1', claimNumber: 3, stepIndex: 2, stepName: 'review', memberId: 'member-1' }
    ])
    expect(started.map((r) => r.environment?.secrets)).toEqual([{ build_KEY: 'build' }, undefined])
    expect(started[1].environment).toBeNull()
  })

  it('falls back to no member when the host has no owner', async () => {
    const { wrapped, scopes, request } = setup()
    await wrapped.start(request('plan'))
    expect(scopes[0]).toMatchObject({ stepIndex: 0, memberId: null })
  })
})
