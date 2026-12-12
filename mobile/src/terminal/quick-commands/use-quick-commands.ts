import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useWorkspaceExecutionHost } from '../../navigation/workspace-execution-host'
import { useHostSettingsChangeSignal } from '../../query/settings-change-signal'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { TerminalQuickCommandProjectSetup } from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-project-scope'
import type { TerminalQuickCommand } from '../../../../src/shared/terminal/quick-commands/terminal-quick-command-types'
import type { TerminalQuickCommandMutation } from '../../../../src/shared/terminal/quick-commands/terminal-quick-commands'
import { useHostQuery } from '../../query/host-query'
import {
  QUICK_COMMANDS_INPUT,
  QUICK_COMMANDS_TARGET,
  quickCommandProjectSetupsQuery,
  quickCommandsErrorText,
  quickCommandsQuery,
  quickCommandsQueryKey,
  saveQuickCommandMutation
} from './quick-commands-host-query'

type Args = {
  client: RpcClient | null
  hostId: string
  enabled: boolean
  // Repo-scoped commands match sibling checkouts of the same project; without a repo only globals show.
  readProjectSetups: boolean
}

type QuickCommandsState = {
  commands: TerminalQuickCommand[]
  projectSetups: readonly TerminalQuickCommandProjectSetup[]
  loading: boolean
  ready: boolean
  error: string | null
  // Serialize optimistic writes and adopt the host’s canonical result.
  persist: (mutation: TerminalQuickCommandMutation) => Promise<boolean>
}

const NO_COMMANDS: TerminalQuickCommand[] = []
const NO_PROJECT_SETUPS: readonly TerminalQuickCommandProjectSetup[] = []

export function useQuickCommands({
  client,
  hostId,
  enabled,
  readProjectSetups
}: Args): QuickCommandsState {
  const t = useMobileTranslation()
  const queryClient = useQueryClient()
  const signalled = useHostSettingsChangeSignal(hostId, client)
  const { data, error, errorUpdateCount, isFetching } = useHostQuery(
    quickCommandsQuery,
    { hostId, client },
    QUICK_COMMANDS_TARGET,
    QUICK_COMMANDS_INPUT,
    { enabled, staleTime: signalled ? Infinity : undefined }
  )
  const exec = useWorkspaceExecutionHost() ?? LOCAL_EXECUTION_HOST_ID
  const { data: projectSetups = NO_PROJECT_SETUPS, isLoading: projectSetupsLoading } = useHostQuery(
    quickCommandProjectSetupsQuery,
    { hostId, client },
    { exec },
    QUICK_COMMANDS_INPUT,
    { enabled: enabled && readProjectSetups }
  )
  // `loadErrors` counts the list's failed reads when the save failed, so a later one shows instead.
  const [saveError, setSaveError] = useState<{ message: string; loadErrors: number } | null>(null)
  // Reopening the screen or another client or host starts a new surface; older save outcomes stay off it.
  const surfaceRef = useRef(0)
  useLayoutEffect(() => {
    surfaceRef.current += 1
    setSaveError(null)
  }, [enabled, client, hostId])

  const persist = useCallback(
    async (mutation: TerminalQuickCommandMutation) => {
      if (!client) {
        return false
      }
      const surface = surfaceRef.current
      setSaveError(null)
      const outcome = await saveQuickCommandMutation(queryClient, { hostId, client }, mutation)
      // Wait for the rollback baseline; mutating before load would invent recovery state.
      if (!outcome) {
        return false
      }
      if (!outcome.superseded && surface === surfaceRef.current) {
        setSaveError(
          outcome.ok
            ? null
            : {
                message:
                  outcome.message ||
                  t('session.useQuickCommands.saveFailed', 'Failed to save quick command'),
                loadErrors:
                  queryClient.getQueryState(quickCommandsQueryKey(hostId))?.errorUpdateCount ?? 0
              }
        )
      }
      return outcome.ok
    },
    [client, hostId, queryClient, t]
  )

  const loadError =
    error === null
      ? null
      : quickCommandsErrorText(error) ||
        t('session.useQuickCommands.loadFailed', 'Failed to load quick commands')

  const ready = data !== undefined && !projectSetupsLoading
  return {
    commands: ready ? data : NO_COMMANDS,
    projectSetups,
    loading: projectSetupsLoading || (data === undefined && isFetching),
    ready,
    error:
      saveError && (error === null || errorUpdateCount === saveError.loadErrors)
        ? saveError.message
        : loadError,
    persist
  }
}
