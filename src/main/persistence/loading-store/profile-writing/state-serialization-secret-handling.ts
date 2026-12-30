import {
  serializeCompleteProfileStateDomains,
  serializeSelectiveProfileStateDomains
} from './profile-state-authority-writes'
import type { ProfileStateDomainReplacement } from './profile-state-authority'
import { randomUUID } from 'node:crypto'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { collectFolderWorkspaceDiffComments } from '../../../workspaces/catalog/folder-workspace-diff-comments'
import {
  PROTECTED_SECRET_SLOT,
  sshPtyOwnerLeaseSecretSlot,
  type ProtectedSecretPlaintext,
  type ProtectedSecretRetentionUpdate
} from '../../../credentials/protected-secret-persistence'
import { stripRetiredGlobalSettings } from '../../applying-settings/terminal-settings-migrations'
import { LEGACY_OPENCODE_GO_API_KEY_SLOT } from '../profile-loading/legacy-opencode-go-api-key-migration'
import { omitDefaultWorktreeMetaFieldsInMap } from '../../../../shared/worktree/metadata/meta-persisted-defaults'
import { projectWorktreeMetaByIdentityOntoLocators } from '../worktree-metadata/worktree-meta-alias-projection'
import { withoutRedundantPartitionGlobals } from '../../../../shared/workspace-session/workspace-session-host-field-ownership'
import { PATCHED_SAVE_DOMAINS, WORKTREE_METADATA_DOMAINS } from '../../profile-save-domains'

import {
  applySecretSentinelSubstitutions,
  type SecretSentinelSubstitution
} from './secret-sentinel-substitution'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { ProfileStateDomainPatch } from '../../profile-state/documents/profile-state-domain-patches'
import {
  WorkspaceSessionSaveBaseline,
  type WorkspaceSessionSaveCandidate
} from './workspace-session-save-baseline'
import { captureSelectiveDomainSave } from './worktree-meta-entry-serialization-cache'

/** Domains whose saved form differs from state; whole saves keep this order after the durable spread. */
const PROJECTED_SAVE_DOMAINS = [
  'worktreeMeta',
  'worktreeMetaByIdentity',
  'workspaceSessionsByHostId',
  'folderWorkspaces',
  'folderWorkspaceDiffComments',
  'sshPtyConsumerRecoveries',
  'settings',
  'ui'
] as const

/** Saved domains derived from another domain's state must be written with it. */
const DEPENDENT_SAVE_DOMAINS = new Map<string, readonly string[]>([
  ['folderWorkspaces', ['folderWorkspaceDiffComments']],
  ...WORKTREE_METADATA_DOMAINS.map((domain): [string, readonly string[]] => [
    domain,
    WORKTREE_METADATA_DOMAINS
  ])
])

function withDependentSaveDomains(domains: ReadonlySet<string>): ReadonlySet<string> {
  const saved = new Set<string>()
  for (const domain of domains) {
    // Memory-only state never reaches disk.
    if (domain === 'githubCache') {
      continue
    }
    saved.add(domain)
    for (const dependent of DEPENDENT_SAVE_DOMAINS.get(domain) ?? []) {
      saved.add(dependent)
    }
  }
  return saved
}

type StateSerializationSecretHandlingOperationsRuntime = Pick<
  StoreRuntimeState,
  'protectedSecrets' | 'state' | 'load'
>

export class StateSerializationSecretHandlingOperations {
  /** What the writer last acknowledged of the patched domains (sessions, worktree metadata); only the
   *  async writer uses it. */
  readonly sessionSaveBaseline = new WorkspaceSessionSaveBaseline()

  constructor(private readonly runtime: StateSerializationSecretHandlingOperationsRuntime) {}

  getDurableState(): Omit<PersistedState, 'githubCache'> {
    const { githubCache: _memoryOnly, ...durable } = this.runtime.state
    return durable
  }

  /** Pending encryption requires full serialization so secret retention stays complete. Patched
   *  domains the writer already holds travel as changed entries with 'patch'; with 'whole' they are
   *  written whole but still recorded as the writer's new copy. */
  buildStateDomainsToSave(
    domains: ReadonlySet<string>,
    sessionSaves?: 'patch' | 'whole'
  ):
    | {
        replacements: ProfileStateDomainReplacement[]
        patches: ProfileStateDomainPatch[]
        sessionCandidates: WorkspaceSessionSaveCandidate[]
        protectedSecretUpdates: ProtectedSecretRetentionUpdate[]
      }
    | undefined {
    // Deferred secrets require retry until a durable commit accepts their encryption.
    if (this.runtime.protectedSecrets.hasPendingEncryption()) {
      return undefined
    }
    const protectedSecretUpdates: ProtectedSecretRetentionUpdate[] = []
    const encrypt = (slot: string, plaintext: string): string => {
      const encrypted = this.runtime.protectedSecrets.encrypt(slot, plaintext)
      if (encrypted.retentionUpdate) {
        protectedSecretUpdates.push(encrypted.retentionUpdate)
      }
      return encrypted.blob
    }
    const saved = withDependentSaveDomains(domains)
    const stateToSave: Record<string, unknown> = {}
    const replaced = new Set<string>()
    const patches: ProfileStateDomainPatch[] = []
    const sessionCandidates: WorkspaceSessionSaveCandidate[] = []
    for (const domain of saved) {
      const { patch, candidate, wholeValue } = captureSelectiveDomainSave({
        baseline: this.sessionSaveBaseline,
        domain,
        sessionSaves,
        state: this.runtime.state,
        projectDomain: () => this.projectDomainToSave(domain, encrypt)
      })
      if (candidate) {
        sessionCandidates.push(candidate)
      }
      if (patch) {
        if (patch.operations.length > 0) {
          patches.push(patch)
        }
        continue
      }
      stateToSave[domain] = wholeValue
      replaced.add(domain)
    }
    return {
      replacements: serializeSelectiveProfileStateDomains(stateToSave, replaced),
      patches,
      sessionCandidates,
      protectedSecretUpdates
    }
  }

  /** With sessionSaves, patched domains are recorded as the writer's next copy; with 'patch', those
   *  the writer already holds travel as changed entries and drop out of the payload and hash. */
  buildStateToSave(
    serializeDomains = false,
    sessionSaves?: 'patch' | 'whole',
    omitRuns = false
  ): {
    domains?: readonly ProfileStateDomainReplacement[]
    payload: Buffer
    stateHash: string
    protectedSecretUpdates: ProtectedSecretRetentionUpdate[]
    patches?: ProfileStateDomainPatch[]
    sessionCandidates?: WorkspaceSessionSaveCandidate[]
  } {
    // Mint slot UUIDs after user data is captured; ciphertext searches could match user data and hide real changes.
    const secretSubs: SecretSentinelSubstitution[] = []
    const protectedSecretUpdates: ProtectedSecretRetentionUpdate[] = []
    let protectedStorageDegraded = false
    const encryptToSentinel = (slot: string, plaintext: string): string => {
      const encrypted = this.runtime.protectedSecrets.encrypt(slot, plaintext)
      if (encrypted.retentionUpdate) {
        protectedSecretUpdates.push(encrypted.retentionUpdate)
      }
      protectedStorageDegraded ||= encrypted.degraded
      const { blob, hashValue = plaintext } = encrypted
      if (blob === plaintext && hashValue === plaintext) {
        return blob
      }
      const sentinel = `orca-secret-slot-${randomUUID()}`
      secretSubs.push({ sentinel, blob, hashValue })
      return sentinel
    }
    // Clone before encryption to keep in-memory state plaintext.
    const stateToSave: Record<string, unknown> = { ...this.getDurableState() }
    for (const domain of PROJECTED_SAVE_DOMAINS) {
      stateToSave[domain] = this.projectDomainToSave(domain, encryptToSentinel)
    }
    if (
      serializeDomains &&
      !('toJSON' in stateToSave && typeof stateToSave.toJSON === 'function')
    ) {
      const patches: ProfileStateDomainPatch[] = []
      const sessionCandidates: WorkspaceSessionSaveCandidate[] = []
      let hashPrefix = protectedStorageDegraded ? 'safeStorage-degraded\0' : ''
      for (const domain of sessionSaves ? PATCHED_SAVE_DOMAINS : []) {
        const { patch, candidate } = this.sessionSaveBaseline.capture(
          domain,
          stateToSave[domain],
          sessionSaves ?? 'whole'
        )
        sessionCandidates.push(candidate)
        if (patch) {
          patches.push(patch)
          delete stateToSave[domain]
          // Keep a patched capture's hash distinct from a whole one; changed entries force a write.
          hashPrefix += `patched:${domain}\0`
        }
      }
      const s = serializeCompleteProfileStateDomains(stateToSave, secretSubs, hashPrefix, omitRuns)
      return {
        domains: s.domains,
        stateHash: s.stateHash,
        get payload() {
          return s.payload
        },
        protectedSecretUpdates,
        patches,
        sessionCandidates
      }
    }
    const serialized = JSON.stringify(stateToSave)
    // Build ciphertext and stable hashes in one pass, reusing literal UTF-8 segments.
    const { payload, stateHash } = applySecretSentinelSubstitutions(
      serialized,
      secretSubs,
      protectedStorageDegraded ? 'safeStorage-degraded\0' : ''
    )
    return { payload, stateHash, protectedSecretUpdates }
  }

  /** The protected values a save of these dirty domains writes; null or empty means a whole save. */
  protectedPlaintexts(dirtyDomains: ReadonlySet<string> | null): ProtectedSecretPlaintext[] {
    const { state, protectedSecrets } = this.runtime
    // Mirrors buildStateDomainsToSave: pending encryption forces a whole save.
    const saved =
      dirtyDomains && dirtyDomains.size > 0 && !protectedSecrets.hasPendingEncryption()
        ? withDependentSaveDomains(dirtyDomains)
        : null
    const writes = (domain: string): boolean => saved === null || saved.has(domain)
    return [
      ...(writes('settings')
        ? [
            {
              slot: PROTECTED_SECRET_SLOT.opencodeSessionCookie,
              plaintext: state.settings.opencodeSessionCookie
            },
            {
              slot: PROTECTED_SECRET_SLOT.httpProxyUrl,
              plaintext: state.settings.httpProxyUrl ?? ''
            },
            {
              slot: PROTECTED_SECRET_SLOT.matterToken,
              plaintext: state.settings.matterToken ?? ''
            }
          ]
        : []),
      ...(writes('ui')
        ? [
            {
              slot: PROTECTED_SECRET_SLOT.browserKagiSessionLink,
              plaintext: state.ui.browserKagiSessionLink ?? ''
            }
          ]
        : []),
      ...(writes('sshPtyConsumerRecoveries')
        ? (state.sshPtyConsumerRecoveries ?? []).map((record) => ({
            slot: sshPtyOwnerLeaseSecretSlot(record.targetId),
            plaintext: record.ownerLease
          }))
        : [])
    ]
  }

  /** The one saved form of each domain, shared by selective and whole saves. */
  private projectDomainToSave(
    domain: string,
    encrypt: (slot: string, plaintext: string) => string
  ): unknown {
    const { state } = this.runtime
    switch (domain) {
      case 'githubCache':
        return undefined
      case 'settings':
        return this.buildSettingsToSave(encrypt)
      case 'ui':
        return {
          ...state.ui,
          browserKagiSessionLink:
            encrypt(
              PROTECTED_SECRET_SLOT.browserKagiSessionLink,
              state.ui.browserKagiSessionLink ?? ''
            ) || null
        }
      // Load normalization restores omitted default metadata fields.
      case 'worktreeMeta':
        return omitDefaultWorktreeMetaFieldsInMap(state.worktreeMeta)
      // Project shared aliases before default omission clones rows, avoiding per-row deep comparisons.
      case 'worktreeMetaByIdentity':
        return state.worktreeMetaByIdentity === undefined
          ? undefined
          : omitDefaultWorktreeMetaFieldsInMap(
              projectWorktreeMetaByIdentityOntoLocators(state.worktreeMetaByIdentity, state)
            )
      // Local owns these globals; host partitions restore defaults on load.
      case 'workspaceSessionsByHostId':
        return state.workspaceSessionsByHostId === undefined
          ? undefined
          : withoutRedundantPartitionGlobals(
              state.workspaceSessionsByHostId,
              state.workspaceSession
            )
      // Relocate notes without mutating in-memory workspace rows; undefined omits the map when none exist.
      case 'folderWorkspaces':
        return (state.folderWorkspaces ?? []).map(({ diffComments: _relocated, ...rest }) => rest)
      case 'folderWorkspaceDiffComments':
        return collectFolderWorkspaceDiffComments(state.folderWorkspaces)
      case 'sshPtyConsumerRecoveries':
        return (state.sshPtyConsumerRecoveries ?? []).map((record) => ({
          ...record,
          ownerLease: encrypt(sshPtyOwnerLeaseSecretSlot(record.targetId), record.ownerLease)
        }))
      default:
        // Own properties only, including domains this build doesn't know.
        return Object.getOwnPropertyDescriptor(state, domain)?.value
    }
  }

  private buildSettingsToSave(encrypt: (slot: string, plaintext: string) => string) {
    const { settings } = this.runtime.state
    return {
      ...stripRetiredGlobalSettings(settings),
      // Older builds change only the legacy flag. A stale false would mask their next opt-in.
      showThreadsSection: settings.showThreadsSection || undefined,
      experimentalThreadsView: settings.showThreadsSection === true,
      ...this.runtime.load.originalExperimentalNativeChat,
      opencodeSessionCookie: encrypt(
        PROTECTED_SECRET_SLOT.opencodeSessionCookie,
        settings.opencodeSessionCookie
      ),
      ...(this.runtime.protectedSecrets.sealedBlob(LEGACY_OPENCODE_GO_API_KEY_SLOT)
        ? { opencodeGoApiKey: encrypt(LEGACY_OPENCODE_GO_API_KEY_SLOT, '') }
        : {}),
      httpProxyUrl: encrypt(PROTECTED_SECRET_SLOT.httpProxyUrl, settings.httpProxyUrl ?? ''),
      matterToken: encrypt(PROTECTED_SECRET_SLOT.matterToken, settings.matterToken ?? '')
    }
  }
}
