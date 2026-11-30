import { toast } from 'sonner'
import { signInErrorCopy } from './native-chat-sign-in-error-copy'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import { recordWebSessionFocusIntent } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import {
  captureRuntimeEnvironmentCall,
  captureWebSessionIntentOwner,
  matchesWebSessionIntentOwner
} from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { refreshWebRuntimeSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/inventory/web-runtime-session-snapshot'
import { startStoppedWslHostForUserAct } from '@/runtime/hosts/wsl/wsl-host-user-start'
import type { AgentSessionAccountKind } from '../../../../../shared/agent-session/failures/agent-session-availability'
import {
  agentSignInErrorKind,
  type AgentSignInResult
} from '../../../../../shared/agent-session/lifecycle/launch/agent-sign-in-contract'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '../../../../../shared/remote-runtime/remote-runtime-client-error-classification'

type HostSignInResult = AgentSignInResult | { outcome: 'terminal' }

export type HostSignInInput = {
  target: RuntimeClientTarget
  worktreeId: string
  groupId?: string
  agent: string
  account: AgentSessionAccountKind | undefined
}

function parseHostSignInResult(value: unknown): HostSignInResult {
  if (typeof value === 'object' && value !== null && 'outcome' in value) {
    if (value.outcome === 'terminal') {
      return { outcome: 'terminal' }
    }
    if (
      (value.outcome === 'started' || value.outcome === 'revealed') &&
      'worktreeId' in value &&
      typeof value.worktreeId === 'string' &&
      'tabId' in value &&
      typeof value.tabId === 'string' &&
      'leafId' in value &&
      typeof value.leafId === 'string' &&
      'ptyId' in value &&
      typeof value.ptyId === 'string'
    ) {
      return {
        outcome: value.outcome,
        worktreeId: value.worktreeId,
        tabId: value.tabId,
        leafId: value.leafId,
        ptyId: value.ptyId
      }
    }
  }
  throw new Error('Unexpected sign-in reply')
}

function reportSignInFailure(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  const kind = agentSignInErrorKind(message)
  toast.error(
    kind
      ? signInErrorCopy(kind)
      : translate(
          'components.native-chat.signIn.failed',
          'Orca couldn’t start sign-in. Try again.'
        ),
    kind ? undefined : { description: message }
  )
}

/** Asks the chat's host to run the agent's own login as its chat would. `terminal`: the host
 *  can't, so the caller types the login command as before. */
export async function signInOnChatHost(
  input: HostSignInInput
): Promise<'started' | 'terminal' | 'failed'> {
  const { target, worktreeId } = input
  const params = {
    worktree: `id:${worktreeId}`,
    agent: input.agent,
    ...(input.account ? { account: input.account } : {}),
    remote: target.kind !== 'local',
    mutationId: createNonSecureContextUuid(),
    ...(input.groupId ? { targetGroupId: input.groupId } : {})
  }
  try {
    if (target.kind === 'local') {
      const result = await callRuntimeRpc<HostSignInResult>(target, 'terminal.signInAgent', params)
      return result.outcome === 'terminal' ? 'terminal' : 'started'
    }
    const environmentId = target.environmentId
    if (!(await startStoppedWslHostForUserAct(environmentId))) {
      return 'failed'
    }
    const intentOwner = captureWebSessionIntentOwner(environmentId)
    const callEnvironment = captureRuntimeEnvironmentCall(
      environmentId,
      intentOwner.pairingRevision
    )
    const request = async (retry: boolean): Promise<HostSignInResult> =>
      parseHostSignInResult(
        unwrapRuntimeRpcResult(
          await callEnvironment({
            method: 'terminal.signInAgent',
            params: retry ? { ...params, retry: true } : params,
            timeoutMs: 15_000
          })
        )
      )
    let result: HostSignInResult
    try {
      result = await request(false)
    } catch (error) {
      // A lost reply may have started the login: only look it up, never start another.
      if (!isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error))) {
        throw error
      }
      result = await request(true)
    }
    if (result.outcome === 'terminal') {
      return 'terminal'
    }
    if (matchesWebSessionIntentOwner(intentOwner)) {
      recordWebSessionFocusIntent(intentOwner, result.worktreeId, result.tabId, result.leafId)
    }
    await refreshWebRuntimeSessionTabsSnapshot(environmentId, result.worktreeId, {
      expectedEnvironmentPairingRevision: intentOwner.pairingRevision,
      acceptCurrentSnapshot: true
    })
    return 'started'
  } catch (error) {
    reportSignInFailure(error)
    return 'failed'
  }
}
