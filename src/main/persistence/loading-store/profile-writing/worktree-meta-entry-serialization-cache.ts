import { types } from 'node:util'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { omitDefaultWorktreeMetaFields } from '../../../../shared/worktree/metadata/meta-persisted-defaults'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { isPatchedSaveDomain } from '../../profile-save-domains'
import type { ProfileStateDomainPatch } from '../../profile-state/documents/profile-state-domain-patches'
import { projectWorktreeMetaByIdentityOntoLocators } from '../worktree-metadata/worktree-meta-alias-projection'
import { getTrackedWorktreeIdentityAliasesVersion } from '../worktree-metadata/worktree-meta-structure-index'
import { serializeProfileStateDomainEntry } from './profile-state-authority-writes'
import {
  isPlainContainer,
  type CachedWorktreeMetaEntry,
  type WorkspaceSessionSaveBaseline,
  type WorkspaceSessionSaveCandidate
} from './workspace-session-save-baseline'

function isMemoizableWorktreeMeta(value: unknown): value is WorktreeMeta {
  return isPlainContainer(value) && !types.isProxy(value)
}

/** Memoize omit-defaults + JSON per WorktreeMeta row reference in a baseline-owned WeakMap. */
export function serializeMemoizedWorktreeMetaEntry(
  cache: WeakMap<object, CachedWorktreeMetaEntry>,
  key: string,
  value: unknown,
  verifyInPlace = Boolean(process.env.VITEST)
): string | undefined | null {
  if (!isMemoizableWorktreeMeta(value)) {
    return serializeProfileStateDomainEntry(key, value)
  }
  const cached = cache.get(value)
  if (cached && cached.key === key) {
    if (verifyInPlace) {
      const fresh = serializeProfileStateDomainEntry(key, omitDefaultWorktreeMetaFields(value))
      if (fresh !== cached.json) {
        throw new Error(
          `Worktree metadata row ${JSON.stringify(key)} was edited in place; replace it instead of mutating it`
        )
      }
    }
    return cached.json
  }
  const json = serializeProfileStateDomainEntry(key, omitDefaultWorktreeMetaFields(value))
  if (typeof json === 'string') {
    cache.set(value, { key, json })
  }
  return json
}

/** Capture one selective domain, using the baseline-owned row JSON memo for warm metadata saves. */
export function captureSelectiveDomainSave(args: {
  baseline: WorkspaceSessionSaveBaseline
  domain: string
  sessionSaves: 'patch' | 'whole' | undefined
  state: Pick<PersistedState, 'worktreeMeta' | 'worktreeMetaByIdentity' | 'worktreeIdentityAliases'>
  projectDomain: () => unknown
}): {
  patch?: ProfileStateDomainPatch
  candidate?: WorkspaceSessionSaveCandidate
  wholeValue?: unknown
} {
  const { baseline, domain, sessionSaves, state, projectDomain } = args
  if (
    sessionSaves === 'patch' &&
    (domain === 'worktreeMeta' || domain === 'worktreeMetaByIdentity') &&
    baseline.hasAcknowledged(domain)
  ) {
    const raw =
      domain === 'worktreeMeta'
        ? state.worktreeMeta
        : state.worktreeMetaByIdentity === undefined
          ? undefined
          : projectWorktreeMetaByIdentityOntoLocators(state.worktreeMetaByIdentity, state)
    const { patch, candidate } = baseline.capture(domain, raw, 'patch', (key, entryValue) =>
      serializeMemoizedWorktreeMetaEntry(baseline.worktreeMetaJsonCache, key, entryValue)
    )
    if (patch) {
      return { patch, candidate }
    }
  }
  const value = projectDomain()
  if (sessionSaves && isPatchedSaveDomain(domain)) {
    const aliases =
      ORCA_LAYOUT_OWNER_IS_MAIN && domain === 'worktreeIdentityAliases'
        ? state.worktreeIdentityAliases
        : undefined
    const aliasVersion = aliases ? getTrackedWorktreeIdentityAliasesVersion(aliases) : null
    const unchangedToken =
      aliases && aliasVersion !== null && value === aliases
        ? { ref: aliases, version: aliasVersion }
        : undefined
    const { patch, candidate } = baseline.capture(
      domain,
      value,
      sessionSaves,
      undefined,
      unchangedToken
    )
    return patch ? { patch, candidate } : { candidate, wholeValue: value }
  }
  return { wholeValue: value }
}
