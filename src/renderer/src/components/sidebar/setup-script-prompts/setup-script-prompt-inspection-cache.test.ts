import { afterEach, describe, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { getDefaultRepoHookSettings } from '../../../../../shared/workspace-setup/repo-hook-settings-defaults'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '../../../../../shared/repository/repo-host-identity'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  clearSetupScriptPromptInspectionCache,
  getSetupScriptPromptRepoFingerprint,
  MAX_SETUP_PROMPT_INSPECTION_CACHE_ENTRIES,
  readCachedSetupScriptPromptState,
  SETUP_PROMPT_INSPECTION_CACHE_TTL_MS,
  syncSetupScriptPromptCacheSettings,
  writeCachedSetupScriptPromptState
} from './setup-script-prompt-inspection-cache'
import type { SetupScriptPromptState } from './setup-script-prompt-render-state'

const baseRepo: Repo = {
  id: 'repo-1',
  path: '/repo-1',
  displayName: 'Repo 1',
  kind: 'git',
  badgeColor: '#888',
  addedAt: 1
}

function makeOkState(repo: Repo): SetupScriptPromptState {
  return {
    status: 'ok',
    repoId: repo.id,
    repoHostIdentity: getRepoHostIdentity(repo),
    hasEffectiveSetup: false,
    hasSharedHooks: false,
    candidate: null
  }
}

afterEach(() => {
  clearSetupScriptPromptInspectionCache()
})

describe('setup-script-prompt-inspection-cache', () => {
  it('expires cached ok and forbidden entries at TTL', () => {
    const key = getRepoHostIdentity(baseRepo)
    const fp = getSetupScriptPromptRepoFingerprint(baseRepo)
    const okState = makeOkState(baseRepo)

    writeCachedSetupScriptPromptState(key, fp, okState, 1_000)
    expect(
      readCachedSetupScriptPromptState(key, fp, 1_000 + SETUP_PROMPT_INSPECTION_CACHE_TTL_MS - 1)
    ).toBe(okState)
    expect(
      readCachedSetupScriptPromptState(key, fp, 1_000 + SETUP_PROMPT_INSPECTION_CACHE_TTL_MS)
    ).toBeNull()

    const forbiddenState: SetupScriptPromptState = {
      status: 'forbidden',
      repoId: baseRepo.id,
      repoHostIdentity: key
    }
    writeCachedSetupScriptPromptState(key, fp, forbiddenState, 2_000)
    expect(
      readCachedSetupScriptPromptState(key, fp, 2_000 + SETUP_PROMPT_INSPECTION_CACHE_TTL_MS - 1)
    ).toBe(forbiddenState)
    expect(
      readCachedSetupScriptPromptState(key, fp, 2_000 + SETUP_PROMPT_INSPECTION_CACHE_TTL_MS)
    ).toBeNull()
  })

  it('does not cache error or distro-stopped results', () => {
    const key = getRepoHostIdentity(baseRepo)
    const fp = getSetupScriptPromptRepoFingerprint(baseRepo)

    writeCachedSetupScriptPromptState(key, fp, makeOkState(baseRepo), 1_000)
    writeCachedSetupScriptPromptState(
      key,
      fp,
      { status: 'error', repoId: baseRepo.id, repoHostIdentity: key },
      1_100
    )
    expect(readCachedSetupScriptPromptState(key, fp, 1_200)).toBeNull()

    writeCachedSetupScriptPromptState(
      key,
      fp,
      { status: 'distro-stopped', repoId: baseRepo.id, repoHostIdentity: key },
      1_300
    )
    expect(readCachedSetupScriptPromptState(key, fp, 1_400)).toBeNull()
  })

  it('invalidates on hookSettings, path, connectionId, or connectionGeneration changes', () => {
    const key = getRepoHostIdentity(baseRepo)
    const fp = getSetupScriptPromptRepoFingerprint(baseRepo, 0)
    writeCachedSetupScriptPromptState(key, fp, makeOkState(baseRepo), 1_000)

    const withLocalSetup = getSetupScriptPromptRepoFingerprint({
      ...baseRepo,
      hookSettings: {
        ...getDefaultRepoHookSettings(),
        scripts: { setup: 'pnpm install', archive: '' }
      }
    })
    expect(readCachedSetupScriptPromptState(key, withLocalSetup, 1_100)).toBeNull()

    writeCachedSetupScriptPromptState(key, fp, makeOkState(baseRepo), 1_000)
    expect(
      readCachedSetupScriptPromptState(key, getSetupScriptPromptRepoFingerprint(baseRepo, 1), 1_100)
    ).toBeNull()

    writeCachedSetupScriptPromptState(key, fp, makeOkState(baseRepo), 1_000)
    expect(
      readCachedSetupScriptPromptState(
        key,
        getSetupScriptPromptRepoFingerprint({ ...baseRepo, connectionId: 'ssh-1' }),
        1_100
      )
    ).toBeNull()
  })

  it('evicts the least-recently-used entry when over capacity', () => {
    const fp = getSetupScriptPromptRepoFingerprint(baseRepo)
    for (let i = 0; i < MAX_SETUP_PROMPT_INSPECTION_CACHE_ENTRIES; i++) {
      const key = getRepoHostIdentityForParts(`repo-${i}`, 'local')
      writeCachedSetupScriptPromptState(
        key,
        fp,
        { ...makeOkState(baseRepo), repoId: `repo-${i}`, repoHostIdentity: key },
        1_000
      )
    }
    // Touch repo-0 so repo-1 becomes the LRU entry.
    const key0 = getRepoHostIdentityForParts('repo-0', 'local')
    const key1 = getRepoHostIdentityForParts('repo-1', 'local')
    expect(readCachedSetupScriptPromptState(key0, fp, 1_000)).not.toBeNull()

    const extraKey = getRepoHostIdentityForParts('repo-extra', 'local')
    writeCachedSetupScriptPromptState(
      extraKey,
      fp,
      { ...makeOkState(baseRepo), repoId: 'repo-extra', repoHostIdentity: extraKey },
      1_000
    )
    expect(readCachedSetupScriptPromptState(key1, fp, 1_000)).toBeNull()
    expect(readCachedSetupScriptPromptState(key0, fp, 1_000)).not.toBeNull()
    expect(readCachedSetupScriptPromptState(extraKey, fp, 1_000)).not.toBeNull()
  })

  it('clears cache when global settings change across remounts', () => {
    const settings1 = getDefaultSettings('/home')
    const settings2 = getDefaultSettings('/home')
    const key = getRepoHostIdentity(baseRepo)
    const fp = getSetupScriptPromptRepoFingerprint(baseRepo)

    expect(syncSetupScriptPromptCacheSettings(settings1)).toBe(false)
    writeCachedSetupScriptPromptState(key, fp, makeOkState(baseRepo), 1_000)
    expect(syncSetupScriptPromptCacheSettings(settings1)).toBe(false)
    expect(readCachedSetupScriptPromptState(key, fp, 1_100)).not.toBeNull()

    expect(syncSetupScriptPromptCacheSettings(settings2)).toBe(true)
    expect(readCachedSetupScriptPromptState(key, fp, 1_100)).toBeNull()
  })
})
