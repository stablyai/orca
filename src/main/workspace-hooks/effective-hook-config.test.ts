import { describe, expect, it } from 'vitest'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import { getDefaultRepoHookSettings } from '../../shared/workspace-setup/repo-hook-settings-defaults'
import { resolveUnattendedSetupDecision } from './effective-hook-config'

function makeRepo(
  hookSettings?: Partial<NonNullable<WorkspaceHookOwner['hookSettings']>>
): WorkspaceHookOwner {
  return {
    id: 'repo-1',
    path: '/tmp/repo',
    displayName: 'repo',
    ...(hookSettings ? { hookSettings: { ...getDefaultRepoHookSettings(), ...hookSettings } } : {})
  }
}

describe('resolveUnattendedSetupDecision', () => {
  it('skips shared repo hooks by default when no explicit decision is requested', () => {
    expect(resolveUnattendedSetupDecision(makeRepo())).toBe('skip')
    expect(resolveUnattendedSetupDecision(makeRepo(), 'inherit')).toBe('skip')
    expect(
      resolveUnattendedSetupDecision(
        makeRepo({
          setupRunPolicy: 'run-by-default',
          commandSourcePolicy: 'shared-only',
          scripts: { setup: '', archive: '' }
        })
      )
    ).toBe('skip')
    expect(
      resolveUnattendedSetupDecision(
        makeRepo({
          setupRunPolicy: 'ask',
          commandSourcePolicy: 'shared-only',
          scripts: { setup: '', archive: '' }
        })
      )
    ).toBe('skip')
  })

  it('allows user-configured local-only setup scripts when policy is run-by-default', () => {
    const localOnlyRepo = makeRepo({
      setupRunPolicy: 'run-by-default',
      commandSourcePolicy: 'local-only',
      scripts: { setup: 'pnpm install', archive: '' }
    })
    expect(resolveUnattendedSetupDecision(localOnlyRepo)).toBe('run')
    expect(resolveUnattendedSetupDecision(localOnlyRepo, 'skip')).toBe('skip')
    expect(
      resolveUnattendedSetupDecision(
        makeRepo({
          setupRunPolicy: 'ask',
          commandSourcePolicy: 'local-only',
          scripts: { setup: 'pnpm install', archive: '' }
        })
      )
    ).toBe('skip')
  })

  it('honors explicit run and skip overrides', () => {
    expect(resolveUnattendedSetupDecision(makeRepo(), 'run')).toBe('run')
    expect(resolveUnattendedSetupDecision(makeRepo(), 'skip')).toBe('skip')
  })
})
