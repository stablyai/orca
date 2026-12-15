import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { getScopedBrowserWorktreeSelector } from './browser-command-target'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

function emptyLocalClient(): RuntimeClient {
  const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
  vi.spyOn(client, 'call').mockImplementation(async (method: string) => {
    if (method === 'worktree.list') {
      return { id: 'request', ok: true, result: { worktrees: [] }, _meta: { runtimeId: 'local' } }
    }
    throw new RuntimeClientError('method_not_found', 'unsupported')
  })
  return client
}

function nextStepsOf(data: unknown): string[] {
  if (data === null || typeof data !== 'object' || !('nextSteps' in data)) {
    return []
  }
  const steps: unknown = data.nextSteps
  return Array.isArray(steps)
    ? steps.filter((step): step is string => typeof step === 'string')
    : []
}

async function nextStepsFor(flags: Map<string, string | boolean>): Promise<string[]> {
  vi.stubEnv('ORCA_STRUCTURED_SESSION', '1')
  vi.stubEnv('ORCA_WORKTREE_ID', '')
  vi.stubEnv('ORCA_WORKSPACE_ID', '')
  const error = await getScopedBrowserWorktreeSelector(flags, '/tmp', emptyLocalClient()).catch(
    (caught: unknown) => caught
  )
  expect(error).toBeInstanceOf(RuntimeClientError)
  return error instanceof RuntimeClientError ? nextStepsOf(error.data) : []
}

describe('scoped browser target tab list hint', () => {
  it('keeps the explicit local pin on the tab list follow-up command', async () => {
    vi.stubEnv('ORCA_ENVIRONMENT', 'build-box')
    const steps = await nextStepsFor(new Map([['environment', 'Local']]))
    expect(steps[0]).toContain('`orca tab list --json --environment local`')
  })

  it('leaves the tab list hint unchanged without a server selection', async () => {
    const steps = await nextStepsFor(new Map())
    expect(steps[0]).toContain('`orca tab list --json`')
    expect(steps[0]).not.toContain('--environment')
  })
})
