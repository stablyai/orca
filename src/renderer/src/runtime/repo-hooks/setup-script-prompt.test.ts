import { describe, expect, it } from 'vitest'
import {
  filterSetupScriptPromptDismissalsToValidRepos,
  getSetupScriptPromptDismissalKey,
  isSetupScriptPromptDismissed,
  setupScriptPromptDismissal
} from './setup-script-prompt'

import { projectEphemeralVmWorkspaceRuntimes } from '../../store/slices/ephemeral-vm/ephemeral-vm-lifecycle'

const PREFIX = 'generation-v1:'

describe('setup script prompt dismissals', () => {
  it('covers every host that registers the same repo', () => {
    const dismissed = [getSetupScriptPromptDismissalKey('repo-1')]

    expect(isSetupScriptPromptDismissed('repo-1', dismissed)).toBe(true)
    expect(isSetupScriptPromptDismissed('repo-2', dismissed)).toBe(false)
  })

  it('keeps a dismissal across fresh VM registrations for the same source', () => {
    const [first, second] = Object.values(
      projectEphemeralVmWorkspaceRuntimes(
        ['one', 'two'].map((id) => ({
          id,
          workspaceId: id,
          recipeId: 'recipe',
          repoId: 'source',
          status: 'running' as const,
          cleanupStatus: 'not_started' as const,
          createdAt: 1,
          updatedAt: 1
        }))
      )
    )
    const clicked = setupScriptPromptDismissal('registration-one', first.sourceRepoId, [])
    expect(clicked.repoId).toBe('source')
    const entries = [getSetupScriptPromptDismissalKey('source')]
    expect(
      setupScriptPromptDismissal('registration-two', second.sourceRepoId, entries).dismissed
    ).toBe(true)
    expect(setupScriptPromptDismissal('source', undefined, entries).dismissed).toBe(true)
    expect(
      setupScriptPromptDismissal('other-registration', 'other-source', entries).dismissed
    ).toBe(false)
    expect(
      setupScriptPromptDismissal('registration-one', first.sourceRepoId, [
        getSetupScriptPromptDismissalKey('registration-one')
      ])
    ).toEqual({ repoId: 'source', dismissed: true, promote: true })
  })

  it('honors a legacy host-qualified dismissal for the same repo', () => {
    const legacy = [`${PREFIX}local\u0000repo-1`]

    expect(isSetupScriptPromptDismissed('repo-1', legacy)).toBe(true)
    expect(isSetupScriptPromptDismissed('repo-2', legacy)).toBe(false)
  })

  it('writes a bare repo key that carries no host', () => {
    expect(getSetupScriptPromptDismissalKey('repo-1')).toBe(`${PREFIX}repo-1`)
  })

  it('keeps a dismissal while any host still registers its repo', () => {
    const identities = new Set(['local\u0000repo-1', 'runtime:vm-1\u0000repo-1'])

    expect(filterSetupScriptPromptDismissalsToValidRepos([`${PREFIX}repo-1`], identities)).toEqual([
      `${PREFIX}repo-1`
    ])
  })

  it('collapses legacy per-host duplicates into one repo dismissal', () => {
    const identities = new Set([
      'local\u0000repo-1',
      'runtime:vm-1\u0000repo-1',
      'local\u0000repo-2'
    ])
    const legacy = [`${PREFIX}local\u0000repo-1`, `${PREFIX}runtime:vm-1\u0000repo-1`]

    expect(filterSetupScriptPromptDismissalsToValidRepos(legacy, identities)).toEqual([
      `${PREFIX}repo-1`
    ])
  })

  it('prunes a dismissal whose repo no host registers', () => {
    const identities = new Set(['local\u0000repo-2'])

    expect(
      filterSetupScriptPromptDismissalsToValidRepos(
        [`${PREFIX}repo-1`, `${PREFIX}local\u0000repo-2`],
        identities
      )
    ).toEqual([`${PREFIX}repo-2`])
  })

  it('returns the same array when pruning changes nothing', () => {
    const identities = new Set(['runtime:vm-1\u0000repo-1'])
    const current = [`${PREFIX}repo-1`]

    expect(filterSetupScriptPromptDismissalsToValidRepos(current, identities)).toBe(current)
  })
})
