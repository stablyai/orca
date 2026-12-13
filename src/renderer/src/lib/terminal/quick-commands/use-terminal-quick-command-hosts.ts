import { useCallback, useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { shallow } from '@/store/shallow'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '../../../../../shared/execution-host/host-setting-overrides'
import { buildExecutionHostRegistry } from '../../../../../shared/execution-host/execution-host-registry'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type {
  RuntimeTerminalQuickCommands,
  TerminalQuickCommandHostsSlice
} from '@/store/terminals/quick-commands/terminal-quick-command-hosts'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { isOrcaCloudRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/orca-cloud-environment-name'
import {
  getTranslatedExecutionHostLabel,
  translateHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-label'
import { readUiLanguageMemoInput } from '@/i18n/ui-language-memo-input'

export type TerminalQuickCommandHost = {
  commands: readonly TerminalQuickCommand[]
  hostId: ExecutionHostId
  label: string
}

export type TerminalQuickCommandMenuHost = {
  globalCommands: TerminalQuickCommand[]
  hostId: ExecutionHostId
  label: string
  repoCommands: TerminalQuickCommand[]
}

export type HostedTerminalQuickCommand = {
  command: TerminalQuickCommand
  hostId: ExecutionHostId
  hostLabel: string
  key: string
  /** Suggested from the project (a cloud workspace's package.json scripts); not saved, so not editable. */
  suggested?: boolean
}

type TerminalQuickCommandHostState = {
  executionHostId: ExecutionHostId
  loadRemote: TerminalQuickCommandHostsSlice['loadRuntimeTerminalQuickCommands'] | null
  remoteConnectionGeneration: number
  remoteEnvironmentId: string | null
  remoteHostId: ExecutionHostId | null
  remoteState: RuntimeTerminalQuickCommands | undefined
  runtimeEnvironments: readonly PublicKnownRuntimeEnvironment[]
  settings: GlobalSettings | null
}

const EMPTY_RUNTIME_ENVIRONMENTS: readonly PublicKnownRuntimeEnvironment[] = []
const DISABLED_TERMINAL_QUICK_COMMAND_HOSTS: TerminalQuickCommandHost[] = []
const DISABLED_TERMINAL_QUICK_COMMAND_HOST_STATE: TerminalQuickCommandHostState = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  loadRemote: null,
  remoteConnectionGeneration: 0,
  remoteEnvironmentId: null,
  remoteHostId: null,
  remoteState: undefined,
  runtimeEnvironments: EMPTY_RUNTIME_ENVIRONMENTS,
  settings: null
}

export function getHostedTerminalQuickCommandKey(
  hostId: ExecutionHostId,
  commandId: string
): string {
  return `${hostId}\0${commandId}`
}

export function shouldShowTerminalQuickCommandHostOwnership(hosts: readonly unknown[]): boolean {
  return hosts.length > 1
}

export function flattenTerminalQuickCommandHosts(
  hosts: readonly TerminalQuickCommandHost[]
): HostedTerminalQuickCommand[] {
  return hosts.flatMap((host) =>
    host.commands.map((command) => ({
      command,
      hostId: host.hostId,
      hostLabel: host.label,
      key: getHostedTerminalQuickCommandKey(host.hostId, command.id)
    }))
  )
}

export function getTerminalQuickCommandHostOptions(
  settings: GlobalSettings | null | undefined,
  runtimeEnvironments: readonly Pick<PublicKnownRuntimeEnvironment, 'id' | 'name'>[]
): { id: ExecutionHostId; label: string; isDefaultLocalLabel?: boolean }[] {
  return buildExecutionHostRegistry({
    repos: [],
    settings,
    hostSource: 'configured-only',
    runtimeEnvironments,
    hostLabelOverrides: getHostDisplayLabelOverrides(settings)
  }).map((host) => ({
    id: host.id,
    label: host.label,
    isDefaultLocalLabel: host.isDefaultLocalLabel
  }))
}

export function useTerminalQuickCommandHosts(
  worktreeId: string,
  enabled = true
): {
  executionHostId: ExecutionHostId
  hosts: TerminalQuickCommandHost[]
  refreshRemoteHost: () => void
  remoteHostLoadFailed: boolean
  remoteHostPending: boolean
} {
  const { i18n } = useTranslation()
  const language = i18n.resolvedLanguage ?? i18n.language
  const {
    executionHostId,
    loadRemote,
    remoteConnectionGeneration,
    remoteEnvironmentId,
    remoteHostId,
    remoteState,
    runtimeEnvironments,
    settings
  } = useAppStoreWithHostStatuses((state, statuses): TerminalQuickCommandHostState => {
    if (!enabled) {
      return DISABLED_TERMINAL_QUICK_COMMAND_HOST_STATE
    }
    const executionHostId = getExecutionHostIdForWorktree(state, worktreeId)
    const parsedExecutionHost = parseExecutionHostId(executionHostId)
    const remoteEnvironmentId =
      parsedExecutionHost?.kind === 'runtime' ? parsedExecutionHost.environmentId : null
    return {
      executionHostId,
      loadRemote: state.loadRuntimeTerminalQuickCommands,
      remoteConnectionGeneration: remoteEnvironmentId
        ? (statuses.get(remoteEnvironmentId)?.connectionGeneration ?? 0)
        : 0,
      remoteEnvironmentId,
      remoteHostId: parsedExecutionHost?.kind === 'runtime' ? parsedExecutionHost.id : null,
      remoteState: remoteEnvironmentId
        ? state.runtimeTerminalQuickCommands.get(remoteEnvironmentId)
        : undefined,
      runtimeEnvironments: state.runtimeEnvironments,
      settings: state.settings
    }
  }, shallow)

  useEffect(() => {
    if (loadRemote && remoteEnvironmentId) {
      void loadRemote(remoteEnvironmentId)
    }
  }, [loadRemote, remoteConnectionGeneration, remoteEnvironmentId])

  const refreshRemoteHost = useCallback((): void => {
    if (loadRemote && remoteEnvironmentId) {
      void loadRemote(remoteEnvironmentId, { force: true })
    }
  }, [loadRemote, remoteEnvironmentId])

  const remoteHostPending = Boolean(
    remoteHostId &&
    remoteEnvironmentId &&
    (remoteState?.connectionGeneration !== remoteConnectionGeneration ||
      remoteState.supported === null ||
      remoteState === undefined)
  )
  const remoteHostLoadFailed = Boolean(
    remoteHostPending &&
    remoteState?.connectionGeneration === remoteConnectionGeneration &&
    !remoteState.loading &&
    remoteState.error
  )

  const hosts = useMemo(() => {
    readUiLanguageMemoInput(language)
    if (!enabled) {
      return DISABLED_TERMINAL_QUICK_COMMAND_HOSTS
    }
    const hostOptions = getTerminalQuickCommandHostOptions(settings, runtimeEnvironments)
    const remoteEnvironment = remoteEnvironmentId
      ? runtimeEnvironments.find((environment) => environment.id === remoteEnvironmentId)
      : undefined
    // An Orca Cloud workspace runs its commands on its sandbox only: this computer's commands
    // can't run there, so offering them was a choice that always fails.
    if (remoteHostId && remoteEnvironment && isOrcaCloudRuntimeEnvironment(remoteEnvironment)) {
      const ready =
        remoteState?.supported === true &&
        remoteState.connectionGeneration === remoteConnectionGeneration
      return [
        {
          commands: ready ? remoteState.commands : [],
          hostId: remoteHostId,
          label:
            hostOptions.find((host) => host.id === remoteHostId)?.label ?? remoteEnvironment.name
        }
      ]
    }
    const localHost = hostOptions.find((host) => host.id === LOCAL_EXECUTION_HOST_ID)
    const result: TerminalQuickCommandHost[] = [
      {
        commands: settings?.terminalQuickCommands ?? [],
        hostId: LOCAL_EXECUTION_HOST_ID,
        label: localHost
          ? translateHostDisplayLabel(localHost)
          : getTranslatedExecutionHostLabel(LOCAL_EXECUTION_HOST_ID)
      }
    ]
    if (
      !remoteHostId ||
      !remoteEnvironmentId ||
      remoteState?.supported !== true ||
      remoteState.connectionGeneration !== remoteConnectionGeneration
    ) {
      return result
    }
    result.push({
      commands: remoteState.commands,
      hostId: remoteHostId,
      label: hostOptions.find((host) => host.id === remoteHostId)?.label ?? remoteEnvironmentId
    })
    return result
  }, [
    enabled,
    language,
    remoteConnectionGeneration,
    remoteEnvironmentId,
    remoteHostId,
    remoteState,
    runtimeEnvironments,
    settings
  ])

  return {
    executionHostId,
    hosts,
    refreshRemoteHost,
    remoteHostLoadFailed,
    remoteHostPending
  }
}
