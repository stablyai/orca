import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveProjectCreateTarget } from './worktree-project-target'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function missingProjectClient(): RuntimeClient {
  const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
  vi.spyOn(client, 'call').mockImplementation(async (method) => ({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'runtime-1' },
    result: method === 'projectHostSetup.list' ? { setups: [] } : { projects: [] }
  }))
  return client
}

function nextStepsOf(data: unknown): string[] {
  if (typeof data !== 'object' || data === null || !('nextSteps' in data)) {
    return []
  }
  const nextSteps = data.nextSteps
  return Array.isArray(nextSteps) && nextSteps.every((step) => typeof step === 'string')
    ? nextSteps
    : []
}

async function nextStepsFor(flags: Map<string, string | boolean>): Promise<string[]> {
  const error = await resolveProjectCreateTarget(flags, missingProjectClient()).catch(
    (caught: unknown) => caught
  )
  if (!(error instanceof RuntimeClientError)) {
    throw new Error('Expected a RuntimeClientError')
  }
  return nextStepsOf(error.data)
}

describe('worktree create --project follow-up hint', () => {
  it('keeps the selected server on the project listing follow-up commands', async () => {
    expect(
      await nextStepsFor(
        new Map([
          ['project', 'missing'],
          ['environment', 'build-box']
        ])
      )
    ).toEqual([
      'Run `orca project list --environment build-box` for project ids and names, and `orca project setups --environment build-box` for where each is set up.'
    ])

    expect(
      await nextStepsFor(
        new Map([
          ['project', 'missing'],
          ['environment', 'Local']
        ])
      )
    ).toEqual([
      'Run `orca project list --environment local` for project ids and names, and `orca project setups --environment local` for where each is set up.'
    ])

    expect(await nextStepsFor(new Map([['project', 'missing']]))).toEqual([
      'Run `orca project list` for project ids and names, and `orca project setups` for where each is set up.'
    ])
  })
})
