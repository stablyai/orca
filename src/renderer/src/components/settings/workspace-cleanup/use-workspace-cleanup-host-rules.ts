import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getDefaultWorkspaceCleanupRules,
  normalizeWorkspaceCleanupRules,
  WORKSPACE_CLEANUP_RULES_CHANGED,
  type WorkspaceCleanupRules
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { errorMessage } from '../../../../../shared/errors/error-message'
import {
  workspaceCleanupSettingsUpdateForHost,
  WORKSPACE_CLEANUP_REVIEWED_SETTINGS_CAPABILITY,
  WORKSPACE_CLEANUP_REVIEW_UNSUPPORTED
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-reviewed-settings'
import { runtimeTargetSupportsCapability } from '@/runtime/rpc/compatibility/runtime-target-capability'
export { serializeWorkspaceCleanupRulesForHost } from '../../../../../shared/workspace-cleanup/workspace-cleanup-reviewed-settings'

type ReviewedSave = { keepWorktreeIds: string[]; requiresGuard: boolean }

/** `unsupported`: a host from before automatic cleanup, which neither reports nor accepts the rules. */
export type WorkspaceCleanupHostRules =
  | { state: 'loading' }
  | { state: 'unsupported' }
  | { state: 'error'; message: string }
  | {
      state: 'ready'
      rules: WorkspaceCleanupRules
      supportsBotWorkspaces: boolean
      supportsDiscardLocalChanges: boolean
    }

type HostSettings = { settings: Partial<GlobalSettings> }

const HOST_SETTINGS_TIMEOUT_MS = 15_000

export function readWorkspaceCleanupHostRules(
  settings: Partial<GlobalSettings>
): WorkspaceCleanupHostRules {
  // Newer hosts always report the key; an older one would reject the strict settings.update.
  if (!settings.workspaceCleanupPolicy) {
    return { state: 'unsupported' }
  }
  const supportsBotWorkspaces = Object.hasOwn(settings.workspaceCleanupPolicy, 'botWorkspaces')
  const normalized = normalizeWorkspaceCleanupRules(settings.workspaceCleanupPolicy)
  // Keep an older remote host's stored 'archive' action so unrelated saves cannot silently enable deletion.
  const inactiveAction =
    settings.workspaceCleanupPolicy.inactive?.action === 'archive'
      ? ('archive' as const)
      : normalized.inactive.action
  const rules: WorkspaceCleanupRules = {
    ...normalized,
    ...(!supportsBotWorkspaces ? { botWorkspaces: { enabled: false } } : {}),
    ...(inactiveAction !== normalized.inactive.action
      ? { inactive: { ...normalized.inactive, action: inactiveAction } }
      : {})
  }
  return {
    state: 'ready',
    rules,
    supportsBotWorkspaces,
    supportsDiscardLocalChanges: Object.hasOwn(
      settings.workspaceCleanupPolicy.inactive ?? {},
      'discardLocalChanges'
    )
  }
}

function readEnvironmentRules(environmentId: string): Promise<WorkspaceCleanupHostRules> {
  return callRuntimeRpc<HostSettings>(
    { kind: 'environment', environmentId },
    'settings.get',
    undefined,
    {
      timeoutMs: HOST_SETTINGS_TIMEOUT_MS
    }
  ).then(
    (result) => readWorkspaceCleanupHostRules(result.settings),
    (error: unknown): WorkspaceCleanupHostRules => ({
      state: 'error',
      message: errorMessage(error)
    })
  )
}

/** The rules belong to the host that owns the repos, so this reads and writes that host's settings. */
export function useWorkspaceCleanupHostRules(
  owner: RuntimeClientTarget | null,
  localSettings: Pick<GlobalSettings, 'workspaceCleanupPolicy'> | null,
  updateLocalSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
): {
  hostRules: WorkspaceCleanupHostRules
  /** The host's rules as they are now; another client may have changed them since the last read. */
  readLatest: () => Promise<WorkspaceCleanupRules | null>
  reload: () => void
  update: (
    rules: WorkspaceCleanupRules,
    expected?: WorkspaceCleanupRules,
    review?: ReviewedSave
  ) => Promise<boolean>
} {
  const t = useTranslate()
  const environmentId = owner?.kind === 'environment' ? owner.environmentId : null
  const currentEnvironment = useRef(environmentId)
  currentEnvironment.current = environmentId
  const [remote, setRemote] = useState<{
    environmentId: string
    hostRules: WorkspaceCleanupHostRules
  } | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!environmentId) {
      return
    }
    let current = true
    void readEnvironmentRules(environmentId).then((hostRules) => {
      if (current) {
        setRemote({ environmentId, hostRules })
      }
    })
    return () => {
      current = false
    }
  }, [environmentId, attempt])

  const reportFailure = (error: unknown): void => {
    toast.error(
      t('components.settings.workspaceCleanup.updateFailed', "Couldn't save the cleanup rules."),
      {
        description: errorMessage(error).includes(WORKSPACE_CLEANUP_REVIEW_UNSUPPORTED)
          ? t(
              'components.settings.workspaceCleanup.reviewUpdateHost',
              'Update Orca on this host to apply reviewed cleanup changes safely.'
            )
          : errorMessage(error)
      }
    )
  }
  const reload = (): void => setAttempt((value) => value + 1)

  if (!owner) {
    return {
      hostRules: { state: 'unsupported' },
      readLatest: () => Promise.resolve(null),
      reload,
      update: () => Promise.resolve(false)
    }
  }
  if (!environmentId) {
    const localRules = localSettings
      ? (localSettings.workspaceCleanupPolicy ?? getDefaultWorkspaceCleanupRules())
      : null
    return {
      hostRules: localRules
        ? {
            state: 'ready',
            rules: localRules,
            supportsBotWorkspaces: true,
            supportsDiscardLocalChanges: true
          }
        : { state: 'loading' },
      // Read the host immediately; the renderer's last settings projection may be stale.
      readLatest: async () => {
        const result = await callRuntimeRpc<HostSettings>(owner, 'settings.get')
        const latest = readWorkspaceCleanupHostRules(result.settings)
        return latest.state === 'ready' ? latest.rules : null
      },
      reload,
      update: async (rules, expected, review) => {
        try {
          const updates = workspaceCleanupSettingsUpdateForHost({
            rules,
            expected,
            ...review,
            requiresGuard: review?.requiresGuard ?? false,
            supportsBotWorkspaces: true,
            supportsDiscardLocalChanges: true,
            supportsReviewedSettings:
              expected !== undefined &&
              (await runtimeTargetSupportsCapability(
                owner,
                WORKSPACE_CLEANUP_REVIEWED_SETTINGS_CAPABILITY
              ))
          })
          if (currentEnvironment.current !== environmentId) {
            return false
          }
          await (expected
            ? callRuntimeRpc(owner, 'settings.update', updates)
            : updateLocalSettings({ workspaceCleanupPolicy: rules }))
          return true
        } catch (error) {
          if (errorMessage(error).includes(WORKSPACE_CLEANUP_RULES_CHANGED)) {
            throw error
          }
          reportFailure(error)
          return false
        }
      }
    }
  }
  const currentRemote = remote?.environmentId === environmentId ? remote.hostRules : null
  const supportsBotWorkspaces =
    currentRemote?.state === 'ready' ? currentRemote.supportsBotWorkspaces : true
  const supportsDiscardLocalChanges =
    currentRemote?.state === 'ready' && currentRemote.supportsDiscardLocalChanges
  return {
    hostRules: currentRemote ?? { state: 'loading' },
    readLatest: async () => {
      const hostRules = await readEnvironmentRules(environmentId)
      if (currentEnvironment.current === environmentId) {
        setRemote({ environmentId, hostRules })
      }
      return hostRules.state === 'ready' ? hostRules.rules : null
    },
    reload,
    update: async (rules, expected, review) => {
      try {
        const updates = workspaceCleanupSettingsUpdateForHost({
          rules,
          expected,
          ...review,
          requiresGuard: review?.requiresGuard ?? false,
          supportsBotWorkspaces,
          supportsDiscardLocalChanges,
          supportsReviewedSettings:
            expected !== undefined &&
            (await runtimeTargetSupportsCapability(
              owner,
              WORKSPACE_CLEANUP_REVIEWED_SETTINGS_CAPABILITY
            ))
        })
        if (currentEnvironment.current !== environmentId) {
          return false
        }
        const result = await callRuntimeRpc<HostSettings>(
          { kind: 'environment', environmentId },
          'settings.update',
          updates,
          { timeoutMs: HOST_SETTINGS_TIMEOUT_MS }
        )
        if (currentEnvironment.current === environmentId) {
          setRemote({ environmentId, hostRules: readWorkspaceCleanupHostRules(result.settings) })
        }
        return true
      } catch (error) {
        if (errorMessage(error).includes(WORKSPACE_CLEANUP_RULES_CHANGED)) {
          throw error
        }
        reportFailure(error)
        return false
      }
    }
  }
}
