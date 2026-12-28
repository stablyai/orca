import type { LinearSlice } from './linear-slice-contract'
import {
  linearConnect,
  linearDisconnect,
  linearDisconnectWorkspace,
  linearSelectWorkspace,
  linearTestConnection
} from '@/runtime/linear/runtime-linear-client'
import { linearChooseConnectionForTarget } from '@/runtime/linear/runtime-linear-account-client'
import {
  beginLinearMutation,
  isCurrentLinearMutation,
  isCurrentLinearStatusRead,
  getLinearStatusReadGeneration
} from './linear-slice-request-state'
import { looksLikeAuthError } from './linear-cache'
import { isIntegrationCredentialDecryptionError } from '../../../../../shared/secure-storage/integration-credential-errors'
import { detachLinearIssuePublication } from './linear-issue-write-publication'
import { isCurrentLinearRuntimeContext, type LinearReadScope } from './linear-slice-scope'
import {
  acknowledgeLinearAccount,
  publishLinearAccountStatus,
  removeLinearAccountWorkspaces,
  readLinearAccountStatus
} from './linear-slice-status-actions'
import type { AppStoreGet, AppStoreSet } from '../../types'

type LinearConnectionAction =
  | 'testLinearConnection'
  | 'connectLinear'
  | 'chooseLinearConnection'
  | 'selectLinearWorkspace'
  | 'disconnectLinear'
  | 'disconnectLinearWorkspace'

/** Each body takes the scope read when the user acted: the default host can change while this chunk loads. */
type LinearConnectionBodies = {
  [K in LinearConnectionAction]: (
    scope: LinearReadScope,
    ...args: Parameters<LinearSlice[K]>
  ) => ReturnType<LinearSlice[K]>
}

export function createLinearConnectionActions(
  set: AppStoreSet,
  get: AppStoreGet
): LinearConnectionBodies {
  const begin = (scope: LinearReadScope) => {
    const mutation = beginLinearMutation()
    const generation = getLinearStatusReadGeneration()
    return {
      current: () =>
        isCurrentLinearMutation(mutation) &&
        isCurrentLinearStatusRead(generation) &&
        isCurrentLinearRuntimeContext(scope.runtimeContextKey, get().settings)
    }
  }
  return {
    testLinearConnection: async (scope, workspaceId) => {
      const { current } = begin(scope)
      try {
        const result = await linearTestConnection(scope.settings, workspaceId)
        if (current()) {
          if (result.ok) {
            acknowledgeLinearAccount(set, get, scope, result.viewer, result.workspace)
          } else if (
            looksLikeAuthError(result.error) ||
            isIntegrationCredentialDecryptionError(result.error)
          ) {
            void readLinearAccountStatus(set, get, scope)
          }
        }
        return result
      } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : 'Test failed' }
      }
    },
    connectLinear: async (scope, access) => {
      const { current } = begin(scope)
      try {
        const result = await linearConnect(scope.settings, access)
        if (current()) {
          if (result.ok) {
            acknowledgeLinearAccount(set, get, scope, result.viewer, result.workspace)
          } else if (
            looksLikeAuthError(result.error) ||
            isIntegrationCredentialDecryptionError(result.error)
          ) {
            void readLinearAccountStatus(set, get, scope)
          }
        }
        return result
      } catch (error) {
        return {
          ok: false as const,
          error: error instanceof Error ? error.message : 'Connection failed'
        }
      }
    },
    chooseLinearConnection: async (scope, choice) => {
      const { current } = begin(scope)
      const status = await linearChooseConnectionForTarget(scope.target, choice)
      if (current()) {
        detachLinearIssuePublication(scope, true)
        publishLinearAccountStatus(set, get, scope, status)
      }
      return status
    },
    selectLinearWorkspace: async (scope, workspaceId) => {
      const { current } = begin(scope)
      const status = await linearSelectWorkspace(scope.settings, workspaceId)
      if (current()) {
        publishLinearAccountStatus(set, get, scope, status)
      }
    },
    disconnectLinear: async (scope) => {
      const { current } = begin(scope)
      detachLinearIssuePublication(scope, true)
      await linearDisconnect(scope.settings)
      if (current()) {
        publishLinearAccountStatus(set, get, scope, {
          connected: false,
          viewer: null,
          connectionChoice: get().linearStatus.connectionChoice
        })
      }
    },
    disconnectLinearWorkspace: async (scope, workspaceId) => {
      const { current } = begin(scope)
      await linearDisconnectWorkspace(scope.settings, workspaceId)
      if (current()) {
        removeLinearAccountWorkspaces(set, get, scope, [workspaceId])
        if (
          get().linearStatusContextKey !== scope.runtimeContextKey ||
          !get().linearStatus.workspaces
        ) {
          void readLinearAccountStatus(set, get, scope)
        }
      }
    }
  }
}
