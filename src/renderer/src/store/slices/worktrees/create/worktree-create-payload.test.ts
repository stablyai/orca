import { describe, expect, it } from 'vitest'
import { MAX_SHIPPED_HOOK_SCRIPT_LENGTH, pickClientHookSettings } from './client-hook-settings'
import type { RepoHookSettings } from '#shared/workspace-setup/orca-yaml-hook-types'
import { getIntlLocale } from '../../../../i18n/i18n'
import { buildRuntimeWorktreeCreateParams } from './worktree-create-payload'
import type { WorktreeCreateRequest } from './worktree-create-payload'
import { buildWebWorktreeCreateParams } from '../../../../web/preload-api/workspaces/web-worktree-create-payload'

function hookSettings(overrides: Partial<RepoHookSettings> = {}): RepoHookSettings {
  return {
    mode: 'override',
    setupRunPolicy: 'run-by-default',
    commandSourcePolicy: 'local-only',
    scripts: { setup: 'pnpm install', archive: 'cleanup' },
    ...overrides
  }
}

describe('pickClientHookSettings', () => {
  it('ships fitting scripts and policies without paths or truncation', () => {
    expect(pickClientHookSettings(hookSettings())).toEqual({
      hookSettings: {
        scripts: { setup: 'pnpm install', archive: 'cleanup' },
        setupRunPolicy: 'run-by-default',
        commandSourcePolicy: 'local-only'
      },
      warnings: []
    })
  })

  it('omits an oversized script and warns instead of truncating it', () => {
    const oversized = 'x'.repeat(MAX_SHIPPED_HOOK_SCRIPT_LENGTH + 1)
    const picked = pickClientHookSettings(
      hookSettings({ scripts: { setup: oversized, archive: 'cleanup' } })
    )
    expect(picked.hookSettings?.scripts).toEqual({ archive: 'cleanup' })
    expect(picked.warnings).toEqual([
      `The setup script was not sent to the workspace host because it exceeds ${MAX_SHIPPED_HOOK_SCRIPT_LENGTH.toLocaleString(getIntlLocale())} characters.`
    ])
    expect(picked.warnings.join('\n')).not.toContain(oversized)
  })

  it('returns no settings payload when every script is oversized and no policy travels', () => {
    const oversized = 'x'.repeat(MAX_SHIPPED_HOOK_SCRIPT_LENGTH + 1)
    const picked = pickClientHookSettings(
      hookSettings({
        setupRunPolicy: undefined,
        commandSourcePolicy: undefined,
        scripts: { setup: oversized, archive: oversized }
      })
    )
    expect(picked.hookSettings).toBeUndefined()
    expect(picked.warnings).toHaveLength(2)
  })
})

describe('buildRuntimeWorktreeCreateParams', () => {
  it('uses the stable creation id as the runtime replay key', () => {
    const request = {
      repoId: 'repo-1',
      name: 'feature-x',
      creationId: 'create-1'
    } satisfies WorktreeCreateRequest
    const params = buildRuntimeWorktreeCreateParams(request, { name: 'feature-x' })

    expect(params.clientMutationId).toBe('create-1')
  })

  it('drops the replay key when retrying after a request mismatch', () => {
    const request = {
      repoId: 'repo-1',
      name: 'feature-x',
      creationId: 'create-1'
    } satisfies WorktreeCreateRequest
    const params = buildRuntimeWorktreeCreateParams(request, {
      name: 'feature-x',
      withoutRetryKey: true
    })

    expect('clientMutationId' in params).toBe(false)
  })

  it('keeps the replay key optional for legacy creates without a creation id', () => {
    const request = { repoId: 'repo-1', name: 'feature-x' } satisfies WorktreeCreateRequest
    const params = buildRuntimeWorktreeCreateParams(request, { name: 'feature-x' })

    expect('clientMutationId' in params).toBe(false)
  })
})

describe('buildWebWorktreeCreateParams', () => {
  it('forwards the client mutation key for runtime replay', () => {
    const params = buildWebWorktreeCreateParams({
      repoId: 'repo-1',
      name: 'feature-x',
      creationId: 'create-1',
      clientMutationId: 'retry-key'
    })

    expect(params.clientMutationId).toBe('retry-key')
  })

  it('omits the client mutation key when the caller has none', () => {
    const params = buildWebWorktreeCreateParams({
      repoId: 'repo-1',
      name: 'feature-x',
      creationId: 'create-1'
    })

    expect('clientMutationId' in params).toBe(false)
  })
})
