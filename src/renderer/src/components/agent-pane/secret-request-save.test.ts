import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcaCloudWorkspaceTarget } from '../../../../shared/hosted-sandbox/cloud-project-api'
import {
  saveSecretRequestValue,
  secretRequestCardHint,
  secretRequestScopes
} from './secret-request-save'

const SANDBOX = `sbx_${'b'.repeat(24)}`

function target(canWrite: Partial<OrcaCloudWorkspaceTarget['canWrite']> = {}) {
  return {
    projectId: 'proj-1',
    sandboxId: SANDBOX,
    canWrite: { project: true, personal: true, thread: true, ...canWrite }
  }
}

describe('secretRequestScopes', () => {
  it('offers this workspace first in a workspace made from a Cloud project', () => {
    expect(
      secretRequestScopes({ target: target(), sharedWorkspace: false, repoWritable: false })
    ).toEqual(['thread', 'personal', 'project'])
  })

  it('leaves out personal and thread values a shared workspace would never get', () => {
    expect(
      secretRequestScopes({ target: target(), sharedWorkspace: true, repoWritable: true })
    ).toEqual(['project'])
  })

  it('offers Project only to someone who can write it', () => {
    expect(
      secretRequestScopes({
        target: target({ project: false }),
        sharedWorkspace: false,
        repoWritable: true
      })
    ).toEqual(['thread', 'personal'])
  })

  it('keeps today’s scopes for a workspace with no Cloud project', () => {
    expect(
      secretRequestScopes({ target: null, sharedWorkspace: false, repoWritable: true })
    ).toEqual(['personal', 'repo'])
    expect(
      secretRequestScopes({ target: null, sharedWorkspace: true, repoWritable: false })
    ).toEqual([])
  })
})

describe('secretRequestCardHint', () => {
  it('maps the hint onto the scopes the card can offer', () => {
    expect(secretRequestCardHint('project', true)).toBe('project')
    expect(secretRequestCardHint('project', false)).toBe('repo')
    expect(secretRequestCardHint('thread', false)).toBeNull()
  })
})

describe('saveSecretRequestValue', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('saves a workspace value through the project, naming the workspace', async () => {
    const setVariable = vi.fn().mockResolvedValue({ ok: true, data: { name: 'API_KEY' } })
    const put = vi.fn()
    vi.stubGlobal('window', { api: { orcaCloudProjects: { setVariable }, cloudSecrets: { put } } })
    const saved = await saveSecretRequestValue({
      target: target(),
      scope: 'thread',
      repoKey: 'github.com/o/r',
      name: 'API_KEY',
      value: 'v'
    })
    expect(saved).toEqual({ ok: true })
    expect(setVariable).toHaveBeenCalledWith('proj-1', 'API_KEY', 'v', {
      scope: 'thread',
      sandboxId: SANDBOX
    })
    expect(put).not.toHaveBeenCalled()
  })

  it('shows a refusal’s message, and treats anything else as not arrived', async () => {
    const setVariable = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'forbidden', message: 'Only owners and admins can change this project.' }
      })
      .mockResolvedValueOnce({ ok: false, error: { code: 'timeout', message: 'Timed out.' } })
    vi.stubGlobal('window', { api: { orcaCloudProjects: { setVariable } } })
    const args = {
      target: target(),
      scope: 'project' as const,
      repoKey: null,
      name: 'K',
      value: 'v'
    }
    expect(await saveSecretRequestValue(args)).toEqual({
      ok: false,
      kind: 'refused',
      code: null,
      message: 'Only owners and admins can change this project.'
    })
    expect(await saveSecretRequestValue(args)).toEqual({ ok: false, kind: 'transport' })
  })

  it('keeps the account routes for a workspace with no Cloud project', async () => {
    const put = vi.fn().mockResolvedValue({ ok: true })
    vi.stubGlobal('window', { api: { cloudSecrets: { put } } })
    await saveSecretRequestValue({
      target: null,
      scope: 'repo',
      repoKey: 'github.com/o/r',
      name: 'K',
      value: 'v'
    })
    expect(put).toHaveBeenCalledWith({
      target: { scope: 'repo', repo: 'github.com/o/r' },
      name: 'K',
      value: 'v'
    })
  })
})
