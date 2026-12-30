import type { Store } from '../../persistence/loading-store/store'
import { getCanonicalUserDataPath } from '../../persistence/loading-store/user-data-path'
import { queueRelaunchProfileGpuPreference } from '../../startup/gpu-preference/profile-gpu-preference-sync'
import { drainGpuPreferenceRegistrySync } from '../../startup/gpu-preference/windows-gpu-preference-sync-queue'
import type {
  CreateLocalOrcaProfileArgs,
  CreateLocalOrcaProfileResult,
  CreateCloudLinkedOrcaProfileArgs,
  CreateCloudLinkedOrcaProfileResult,
  FindOrcaProfileProjectsByPathArgs,
  FindOrcaProfileProjectsByPathResult,
  OrcaProfileAppExit,
  RefreshCurrentOrcaProfileAuthResult,
  SwitchOrcaProfileArgs,
  SwitchOrcaProfileResult,
  TransferOrcaProfileProjectArgs,
  TransferOrcaProfileProjectResult,
  ConnectCurrentOrcaProfileResult,
  SelectOrcaProfileOrgArgs,
  SelectOrcaProfileOrgResult,
  SignOutCurrentOrcaProfileArgs,
  SignOutCurrentOrcaProfileResult
} from '../../../shared/orca-profiles/orca-profiles'
import {
  createLocalOrcaProfile,
  getOrcaProfileListState,
  setActiveOrcaProfile
} from '../../orca-profiles/profile-index-store'
import { initializeNewOrcaProfileState } from '../../orca-profiles/storage/new-profile-state'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { transferOrcaProfileProject } from '../../orca-profiles/project-transfer/profile-project-transfer'
import { transferActiveProfileProject } from '../../orca-profiles/project-transfer/profile-active-transfer'
import { findOrcaProfileProjectsByPath } from '../../orca-profiles/catalog/profile-project-presence'
import {
  flushActiveProfileBeforeFileMutation,
  flushActiveProfileBeforeRelaunch
} from '../../orca-profiles/storage/profile-persistence-deadline'
import { normalizeExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { OrcaAccountService } from '../../orca-profiles/orca-account-service'
import {
  isOrcaCloudConsoleSection,
  type OrcaCloudConsoleOpenResult
} from '../../../shared/orca-cloud-console'
import { cancelOrcaCloudSignIn } from '../../orca-profiles/cloud-auth/profile-cloud-sign-in-progress'
import { isSignInRequiredByManagedPolicy } from '../../orca-profiles/managed-policy/managed-policy-state'
import { profileIdFromArgs } from './orca-profile-id-arg'
import type { scheduleProfileRelaunch } from './orca-profile-relaunch'
import { transferProjectArgsFromUnknown } from './orca-profile-project-transfer-args'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

export type RegisterOrcaProfileHandlersOptions = {
  scheduleProfileRelaunch: typeof scheduleProfileRelaunch
  onBeforeRelaunch?: () => void | Promise<void>
  onRelaunchCommitted?: () => void
}

function findProjectsByPathArgsFromUnknown(args: unknown): FindOrcaProfileProjectsByPathArgs {
  if (!args || typeof args !== 'object') {
    throw new Error('invalid_orca_profile_project_path')
  }
  const candidate = args as FindOrcaProfileProjectsByPathArgs
  const path = typeof candidate.path === 'string' ? candidate.path.trim() : ''
  if (!path) {
    throw new Error('invalid_orca_profile_project_path')
  }
  let executionHostId: FindOrcaProfileProjectsByPathArgs['executionHostId'] = null
  if (candidate.executionHostId !== null && candidate.executionHostId !== undefined) {
    if (typeof candidate.executionHostId !== 'string') {
      throw new Error('invalid_orca_profile_project_path')
    }
    executionHostId = normalizeExecutionHostId(candidate.executionHostId)
    if (!executionHostId) {
      throw new Error('invalid_orca_profile_project_path')
    }
  }
  return {
    path,
    connectionId:
      typeof candidate.connectionId === 'string' ? candidate.connectionId.trim() || null : null,
    executionHostId,
    excludeProfileId:
      typeof candidate.excludeProfileId === 'string'
        ? candidate.excludeProfileId.trim() || null
        : null
  }
}

function orgIdFromUnknown(args: unknown): string {
  if (!args || typeof args !== 'object') {
    throw new Error('invalid_orca_profile_org_selection')
  }
  const orgId = (args as SelectOrcaProfileOrgArgs).orgId?.trim()
  if (!orgId) {
    throw new Error('invalid_orca_profile_org_selection')
  }
  return orgId
}

function signOutArgsFromUnknown(args: unknown): SignOutCurrentOrcaProfileArgs | undefined {
  if (args === undefined) {
    return undefined
  }
  // A malformed account must not widen into signing out whoever is linked.
  if (
    typeof args !== 'object' ||
    args === null ||
    !('expectedUserId' in args) ||
    typeof args.expectedUserId !== 'string' ||
    !args.expectedUserId
  ) {
    throw new Error('invalid_orca_profile_sign_out')
  }
  return { expectedUserId: args.expectedUserId }
}

function createCloudLinkedProfileArgsFromUnknown(args: unknown): CreateCloudLinkedOrcaProfileArgs {
  if (!args || typeof args !== 'object') {
    return {}
  }
  const candidate = args as CreateCloudLinkedOrcaProfileArgs
  const orgId = typeof candidate.orgId === 'string' ? candidate.orgId.trim() : undefined
  const name = typeof candidate.name === 'string' ? candidate.name.trim() : undefined
  return {
    ...(orgId ? { orgId } : {}),
    ...(name ? { name } : {})
  }
}

async function runBeforeProfileRelaunch(
  options: RegisterOrcaProfileHandlersOptions,
  destinationProfileId?: string
): Promise<void> {
  try {
    // The active profile or its writer already changed before this hook.
    options.onRelaunchCommitted?.()
    // The relaunched profile must not race the registry write that picks its GPU.
    if (destinationProfileId !== undefined) {
      queueRelaunchProfileGpuPreference(destinationProfileId, getCanonicalUserDataPath())
    }
    await drainGpuPreferenceRegistrySync()
    await options.onBeforeRelaunch?.()
  } catch (error) {
    console.warn(
      '[orca-profiles] Pre-relaunch cleanup failed; continuing profile switch:',
      error instanceof Error ? error.name : typeof error
    )
  }
}

export function registerOrcaProfileActionHandlers(
  store: Store,
  orcaAccount: OrcaAccountService,
  options: RegisterOrcaProfileHandlersOptions,
  ipc: IpcHandleRegistrar
): void {
  const { scheduleProfileRelaunch } = options
  function initializeProfile(id: string): Promise<void> {
    const settings = store.getSettings()
    return initializeNewOrcaProfileState(id, settings.telemetry, getProfileUserDataPath(), {
      ...settings,
      groupBy: store.getUI().groupBy
    })
  }

  ipc.handle(
    'orcaProfiles:createLocal',
    async (_event, args?: CreateLocalOrcaProfileArgs): Promise<CreateLocalOrcaProfileResult> => {
      if (isSignInRequiredByManagedPolicy()) {
        throw new Error('local_profile_disabled_by_managed_policy')
      }
      return createLocalOrcaProfile(args, getProfileUserDataPath(), initializeProfile)
    }
  )

  ipc.handle(
    'orcaProfiles:switch',
    async (event, args: SwitchOrcaProfileArgs): Promise<SwitchOrcaProfileResult> => {
      const profileId = profileIdFromArgs(args)
      const current = getOrcaProfileListState()
      if (profileId === current.activeProfileId) {
        return { status: 'already-active' }
      }
      if (isSignInRequiredByManagedPolicy()) {
        const target = current.profiles.find((profile) => profile.id === profileId)
        if (!target || target.kind === 'local' || !target.cloud) {
          throw new Error('local_profile_disabled_by_managed_policy')
        }
      }

      // Flush the source profile before switching the startup index; keep its writer alive through relaunch cleanup.
      await flushActiveProfileBeforeRelaunch(store)
      setActiveOrcaProfile(profileId)
      await runBeforeProfileRelaunch(options, profileId)

      return {
        status: scheduleProfileRelaunch('profile-switch', event.sender, 'profile-switched')
      }
    }
  )

  ipc.handle(
    'orcaProfiles:transferProject',
    async (
      event,
      rawArgs: TransferOrcaProfileProjectArgs
    ): Promise<TransferOrcaProfileProjectResult> => {
      const args = transferProjectArgsFromUnknown(rawArgs)
      const current = getOrcaProfileListState()
      if (args.targetProfileId === current.activeProfileId) {
        throw new Error('active_target_orca_profile_transfer_requires_relaunch')
      }
      if (args.mode === 'move' && args.sourceProfileId === current.activeProfileId) {
        // Finish transfer before relaunch side effects so validation failure cannot strand the app quitting.
        const result = await transferActiveProfileProject(
          args,
          getProfileUserDataPath(),
          store,
          async () => {
            await runBeforeProfileRelaunch(options)
            scheduleProfileRelaunch('profile-transfer', event.sender)
          }
        )
        if (result.status === 'transferred') {
          await runBeforeProfileRelaunch(options, args.targetProfileId)
          let appExit: OrcaProfileAppExit
          try {
            setActiveOrcaProfile(args.targetProfileId)
          } catch (error) {
            // The source profile stays active and opens again, so it gets its own GPU back.
            queueRelaunchProfileGpuPreference(args.sourceProfileId, getCanonicalUserDataPath())
            await drainGpuPreferenceRegistrySync()
            throw error
          } finally {
            // The source has already changed and its writer cannot resume.
            appExit = scheduleProfileRelaunch('profile-transfer', event.sender, 'project-moved')
          }
          return { ...result, appExit }
        }
        return result
      }
      if (args.sourceProfileId !== current.activeProfileId) {
        await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
        return transferOrcaProfileProject(args, getProfileUserDataPath())
      }
      const maintenance = await flushActiveProfileBeforeFileMutation(store)
      try {
        return transferOrcaProfileProject(args, getProfileUserDataPath())
      } finally {
        await maintenance.resume()
      }
    }
  )

  ipc.handle(
    'orcaProfiles:findProjectProfiles',
    (_event, rawArgs: FindOrcaProfileProjectsByPathArgs): FindOrcaProfileProjectsByPathResult =>
      findOrcaProfileProjectsByPath(
        findProjectsByPathArgsFromUnknown(rawArgs),
        getProfileUserDataPath()
      )
  )

  ipc.handle(
    'orcaProfiles:createCloudLinked',
    async (
      _event,
      rawArgs?: CreateCloudLinkedOrcaProfileArgs
    ): Promise<CreateCloudLinkedOrcaProfileResult> =>
      orcaAccount.createCloudLinked(
        createCloudLinkedProfileArgsFromUnknown(rawArgs),
        initializeProfile
      )
  )
}

export function registerOrcaAccountActions(
  orcaAccount: OrcaAccountService,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('orcaProfiles:connectCurrent', (): Promise<ConnectCurrentOrcaProfileResult> =>
    orcaAccount.connect()
  )

  ipc.handle('orcaProfiles:cancelSignIn', (): void => cancelOrcaCloudSignIn())

  ipc.handle('orcaProfiles:refreshAuth', (): Promise<RefreshCurrentOrcaProfileAuthResult> =>
    orcaAccount.refreshAuth()
  )

  ipc.handle(
    'orcaProfiles:signOutCurrent',
    async (_event, rawArgs?: unknown): Promise<SignOutCurrentOrcaProfileResult> =>
      orcaAccount.signOut(signOutArgsFromUnknown(rawArgs))
  )

  ipc.handle(
    'orcaProfiles:selectOrg',
    async (_event, rawArgs: SelectOrcaProfileOrgArgs): Promise<SelectOrcaProfileOrgResult> =>
      orcaAccount.selectOrg(orgIdFromUnknown(rawArgs))
  )

  ipc.handle(
    'orcaProfiles:openCloudConsole',
    async (_event, rawArgs: unknown): Promise<OrcaCloudConsoleOpenResult> => {
      const section =
        typeof rawArgs === 'object' && rawArgs !== null && 'section' in rawArgs
          ? rawArgs.section
          : undefined
      if (!isOrcaCloudConsoleSection(section)) {
        return { status: 'failed', error: 'invalid_orca_cloud_console_section' }
      }
      return orcaAccount.openConsole(section)
    }
  )
}
