import type { LegacyPaneKeyAliasEntry } from '../../../../shared/orca-profiles/persisted-state-types'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import type { AutomationRunsPatchInput } from '../../profile-state/automation-runs/profile-state-automation-runs-model'
import type { ProfileStateDatabaseQuarantine } from '../../profile-state/recovery/profile-state-database-quarantine'
import type { ProfileStateDomainPatch } from '../../profile-state/documents/profile-state-domain-patches'

export type ProfileStateMaintenance = {
  resume(): Promise<void>
}

// Keep compatibility/offline persistence loadable without eagerly importing SQLite.
export type ProfileStateAuthority = {
  readonly asynchronous?: false
  /** Undefined means this authority has no saved state. */
  readSerializedState(): string | undefined

  assertCurrentRevision?: () => void
  /** Inspect a lost acknowledgment without advancing the writer's revision. */
  readCommittedBotSpecialty?: (
    botId: string,
    hostId: string,
    createdAt: number
  ) => Promise<Record<string, unknown> | undefined>

  /** Without selective domain writes, callers replace the full document. */
  writeSerializedDomains?: (replacements: readonly ProfileStateDomainReplacement[]) => void

  /** Commit definitions and run projections atomically without serializing unrelated domains. */
  writeSerializedAutomationRuns?: (
    replacements: readonly ProfileStateDomainReplacement[],
    runs: readonly AutomationRun[]
  ) => void

  /** Commit the full storage document; stale revisions may be rejected. */
  writeSerializedState(payload: Buffer): void

  /** Omitted domains and null payloads are deleted. */
  writeCompleteSerializedDomains?: (replacements: readonly ProfileStateDomainReplacement[]) => void

  scheduleBackup?: () => void

  drainBackups?: (cancel?: boolean) => Promise<void>

  writeJsonExport?: (targetPath: string) => number

  quarantineDatabase?: (quarantineRoot?: string, reason?: string) => ProfileStateDatabaseQuarantine

  close?: () => void

  /** Resume is permitted only after a clean maintenance close. */
  pauseForMaintenance?: () => Promise<ProfileStateMaintenance>
}

export type AsyncProfileStateAuthority = Omit<
  ProfileStateAuthority,
  | 'asynchronous'
  | 'assertCurrentRevision'
  | 'writeSerializedDomains'
  | 'writeSerializedAutomationRuns'
  | 'writeSerializedState'
  | 'writeCompleteSerializedDomains'
  | 'writeJsonExport'
  | 'quarantineDatabase'
  | 'close'
> & {
  readonly asynchronous: true
  assertWritable(): void
  abort(): Promise<void>
  assertCurrentRevision(): Promise<void>
  /** Patches carry only changed entries of split domains; the writer applies them to its copy. */
  writeSerializedDomains(
    replacements: readonly ProfileStateDomainReplacement[],
    patches?: readonly ProfileStateDomainPatch[]
  ): Promise<void>
  writeSerializedAutomationRuns(
    replacements: readonly ProfileStateDomainReplacement[],
    runs: readonly AutomationRun[],
    patches?: readonly ProfileStateDomainPatch[]
  ): Promise<void>
  writeAutomationRunsPatch(
    replacements: readonly ProfileStateDomainReplacement[],
    patch: AutomationRunsPatchInput,
    patches?: readonly ProfileStateDomainPatch[]
  ): Promise<void>
  writeSerializedState(payload: Buffer): Promise<void>
  /** Patched session and automation-run domains are kept and updated in place of whole payloads. */
  writeCompleteSerializedDomains(
    replacements: readonly ProfileStateDomainReplacement[],
    patches?: readonly ProfileStateDomainPatch[],
    automationRunsPatch?: AutomationRunsPatchInput
  ): Promise<void>
  quarantineDatabase(
    quarantineRoot?: string,
    reason?: string
  ): Promise<ProfileStateDatabaseQuarantine>
  close(): Promise<void>
  /** Hands ownership to an in-process SQLite authority when the worker bundle disappeared on disk. */
  retireToSyncAuthority?: () => Promise<ProfileStateAuthority>
}

export type ProfileStatePersistenceAuthority = ProfileStateAuthority | AsyncProfileStateAuthority

export type ProfileStateDomainReplacement = {
  domain: string
  /** Null removes this domain. */
  payload: string | null
}

export type ProfileStateStartupPaneAlias = Omit<LegacyPaneKeyAliasEntry, 'ptyId'>

export type ProfileStateAuthorityInitialState<
  Authority extends ProfileStatePersistenceAuthority = ProfileStateAuthority
> = {
  readonly authority: Authority
  readonly unboundPaneAliases?: readonly ProfileStateStartupPaneAlias[]
} & (
  | { readonly serializedState: string | undefined; readonly takeParsedState?: never }
  | {
      readonly serializedState?: never
      /** Transfer this storage-form object once, before decryption or mutation. */
      readonly takeParsedState: () => Record<string, unknown> | undefined
    }
)
