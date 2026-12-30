import { useCallback, useEffect, useState } from 'react'
import { getRepoExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import { readAcrossReconnect } from '../../../transport/rpc/read-across-reconnect'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { readRepoHooksSetupCommand } from '../setup-hook-trust'
import { newWorkspaceSetupHooksRead } from './new-workspace-operations'
import { getRepoSetupAgentStartupPolicy } from '../../../../../src/shared/workspace-setup/repo-hook-settings-defaults'
import type { SetupDecision as WorkspaceCreateSetupDecision } from '../../../../../src/shared/worktree/create-types'
import type { MobileWorkspaceRepo, SetupHookDetails } from '../forms/new-worktree-modal-types'

type SetupScriptValues = {
  pending: boolean
  details: SetupHookDetails | null
  setupDecisionChoice: Exclude<WorkspaceCreateSetupDecision, 'inherit'> | null
  runSetup: boolean
  waitForSetupChoice: boolean | null
}

export function useNewWorkspaceSetupScript(args: {
  client: RpcClient | null
  selectedRepo: MobileWorkspaceRepo | null
}): {
  pending: boolean
  setupCommand: string | null
  setupSource: string | null
  setupRunPolicy: SetupHookDetails['runPolicy']
  setupDecisionChoice: Exclude<WorkspaceCreateSetupDecision, 'inherit'> | null
  setSetupDecisionChoice: (decision: Exclude<WorkspaceCreateSetupDecision, 'inherit'>) => void
  runSetup: boolean
  setRunSetup: (run: boolean) => void
  /** Null when the host reports no setup script to wait for (or predates the report). */
  waitForSetup: boolean | null
  /** The user's own flip of the switch, saved before create; null when untouched or hidden. */
  waitForSetupChoice: boolean | null
  setWaitForSetup: (wait: boolean) => void
} {
  const { client, selectedRepo } = args
  const repoId = selectedRepo?.id ?? null
  const executionHostId = selectedRepo ? getRepoExecutionHostId(selectedRepo) : null
  const emptyValues: SetupScriptValues = {
    pending: Boolean(client && repoId),
    details: null,
    setupDecisionChoice: null,
    runSetup: true,
    waitForSetupChoice: null
  }
  const [state, setState] = useState({ client, repoId, executionHostId, ...emptyValues })
  const matchesOwner =
    state.client === client && state.repoId === repoId && state.executionHostId === executionHostId
  if (!matchesOwner) {
    setState({ client, repoId, executionHostId, ...emptyValues })
  }
  const {
    pending,
    details: activeDetails,
    setupDecisionChoice,
    runSetup,
    waitForSetupChoice
  } = matchesOwner ? state : emptyValues
  const updateChoices = useCallback(
    (values: Partial<SetupScriptValues>) => {
      setState((current) =>
        current.client === client &&
        current.repoId === repoId &&
        current.executionHostId === executionHostId
          ? { ...current, ...values }
          : current
      )
    },
    [client, repoId, executionHostId]
  )

  useEffect(() => {
    if (!client || !repoId) {
      return
    }
    const reading = new AbortController()
    void readAcrossReconnect(
      client,
      () => newWorkspaceSetupHooksRead.request(client, { repo: `id:${repoId}` }),
      reading.signal
    )
      .then((reply) => {
        const hooks = newWorkspaceSetupHooksRead.interpret(reply)
        if (reading.signal.aborted) {
          return
        }
        if (!hooks.accepted) {
          updateChoices({ pending: false })
          return
        }
        const result = hooks.value
        const command = readRepoHooksSetupCommand(result)
        const runPolicy = result.setupRunPolicy ?? 'run-by-default'
        updateChoices({
          pending: false,
          details: {
            repoId,
            command,
            source: result.source,
            runPolicy,
            // As desktop: default tabs alone are no setup to wait for; older hosts send no setupConfig.
            agentCanWaitForSetup: !!result.setupConfig && result.setupConfig.kind !== 'default-tabs'
          },
          setupDecisionChoice: null,
          waitForSetupChoice: null,
          runSetup: runPolicy !== 'skip-by-default'
        })
      })
      .catch(() => {
        if (!reading.signal.aborted) {
          updateChoices({ pending: false })
        }
      })
    return () => reading.abort()
  }, [client, repoId, updateChoices])

  return {
    pending,
    setupCommand: activeDetails?.command ?? null,
    setupSource: activeDetails?.source ?? null,
    setupRunPolicy: activeDetails?.runPolicy ?? 'run-by-default',
    setupDecisionChoice,
    setSetupDecisionChoice: (setupDecisionChoice) => updateChoices({ setupDecisionChoice }),
    runSetup,
    setRunSetup: (runSetup) => updateChoices({ runSetup }),
    waitForSetup: activeDetails?.agentCanWaitForSetup
      ? (waitForSetupChoice ??
        getRepoSetupAgentStartupPolicy(selectedRepo ?? undefined) === 'wait-for-setup')
      : null,
    waitForSetupChoice: activeDetails?.agentCanWaitForSetup ? waitForSetupChoice : null,
    setWaitForSetup: (waitForSetupChoice) => updateChoices({ waitForSetupChoice })
  }
}
