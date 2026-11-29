import { describe, expect, it } from 'vitest'
import {
  filterSetupScriptPromptDismissalsToValidRepos,
  getSetupScriptPromptDismissalKey,
  isSetupScriptPromptDismissed
} from './setup-script-prompt'

const PREFIX = 'generation-v1:'

describe('setup script prompt dismissals', () => {
  it('covers every host that registers the same repo', () => {
    const dismissed = [getSetupScriptPromptDismissalKey('repo-1')]

    expect(isSetupScriptPromptDismissed('repo-1', dismissed)).toBe(true)
    // A recipe workspace registers the repo on a fresh host; the key no longer names a host.
    expect(isSetupScriptPromptDismissed('repo-2', dismissed)).toBe(false)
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
