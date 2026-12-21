import { shallow } from '@/store/shallow'
import {
  jiraConnect,
  jiraDisconnect,
  jiraSelectSite,
  jiraStatus,
  jiraTestConnection
} from '@/runtime/jira/runtime-jira-client'
import { jiraReadStatus } from '@/runtime/jira/runtime-jira-summary-client'
import { getProviderRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { translate } from '@/i18n/i18n'
import type { JiraConnectionStatus } from '../../../../../shared/jira/jira-types'
import type { JiraSlice, JiraSliceGet, JiraSliceSet } from './jira-slice-contract'
import {
  beginJiraMutation,
  clearJiraInflightRequests,
  currentJiraMutationGeneration,
  EMPTY_JIRA_READ_CACHES,
  getSelectedJiraSiteId,
  isCurrentJiraMutation,
  isCurrentJiraRuntimeContext,
  isCurrentJiraStatusRead,
  jiraStatusUpdate,
  nextJiraStatusReadGeneration
} from './jira-read-coordination'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'

type JiraConnectionActions = Pick<
  JiraSlice,
  | 'checkJiraConnection'
  | 'confirmJiraConnection'
  | 'readJiraStatus'
  | 'connectJira'
  | 'testJiraConnection'
  | 'selectJiraSite'
  | 'disconnectJira'
>

function hasJiraStatusChanged(
  previous: JiraSlice['jiraStatus'],
  next: JiraSlice['jiraStatus']
): boolean {
  return (
    previous.connected !== next.connected ||
    previous.credentialError !== next.credentialError ||
    previous.credentialProtection !== next.credentialProtection ||
    previous.supportsScopedTokens !== next.supportsScopedTokens ||
    previous.activeSiteId !== next.activeSiteId ||
    !shallow(previous.viewer, next.viewer) ||
    getSelectedJiraSiteId(previous) !== getSelectedJiraSiteId(next) ||
    (previous.sites?.length ?? 0) !== (next.sites?.length ?? 0) ||
    (previous.sites ?? []).some((site, index) => !shallow(site, next.sites?.[index]))
  )
}

export function createJiraConnectionActions(
  set: JiraSliceSet,
  get: JiraSliceGet
): JiraConnectionActions {
  // The newest status read, so an older read of the same host and session answers with its result.
  let newestStatusRead: {
    generation: number
    contextKey: string
    connected: Promise<boolean>
  } | null = null
  const readJiraStatusOnce = async (
    contextKey: string,
    statusReadGeneration: number
  ): Promise<boolean> => {
    const mutationGeneration = currentJiraMutationGeneration()
    if (get().jiraStatusContextKey !== contextKey) {
      set({ jiraStatusChecked: false })
    }
    let status: JiraConnectionStatus | null = null
    try {
      status = await jiraStatus(defaultScopeSource(get().settings))
    } catch {
      // A failed read leaves `status` null; it is stored as disconnected below.
    }
    if (
      mutationGeneration !== currentJiraMutationGeneration() ||
      getProviderRuntimeContextKey(get().settings) !== contextKey
    ) {
      return false
    }
    if (!isCurrentJiraStatusRead(statusReadGeneration)) {
      // Why: opening Tasks mid-read starts a newer read of the same host and session, often sharing
      // this read's response. Only that read stores its result, so this one answers with it.
      const newest = newestStatusRead
      return newest && newest.generation > statusReadGeneration && newest.contextKey === contextKey
        ? newest.connected
        : false
    }
    if (!status) {
      if (get().jiraStatusContextKey !== contextKey || get().jiraStatus.connected) {
        set((state) => jiraStatusUpdate(state, contextKey, { connected: false, viewer: null }))
      } else if (!get().jiraStatusChecked) {
        set({ jiraStatusChecked: true, jiraStatusContextKey: contextKey })
      }
      return false
    }
    const previous = get().jiraStatus
    if (get().jiraStatusContextKey !== contextKey || hasJiraStatusChanged(previous, status)) {
      set((state) => jiraStatusUpdate(state, contextKey, status))
    } else if (!get().jiraStatusChecked) {
      set({ jiraStatusChecked: true, jiraStatusContextKey: contextKey })
    }
    return status.connected
  }
  // `force` reads the status every time; otherwise a checked status of the current host and session
  // answers. A newer read answers for an older one. False when the read failed, or a mutation or a
  // host change superseded it.
  const refreshJiraStatus = async (force: boolean): Promise<boolean> => {
    const contextKey = getProviderRuntimeContextKey(get().settings)
    if (!force && get().jiraStatusChecked && get().jiraStatusContextKey === contextKey) {
      return get().jiraStatus.connected
    }
    const generation = nextJiraStatusReadGeneration()
    const connected = readJiraStatusOnce(contextKey, generation)
    newestStatusRead = { generation, contextKey, connected }
    return connected
  }
  return {
    checkJiraConnection: async () => {
      await refreshJiraStatus(true)
    },

    confirmJiraConnection: () => refreshJiraStatus(false),

    readJiraStatus: async (sourceContext) => jiraReadStatus(sourceContext),

    connectJira: async (args) => {
      const requestGeneration = beginJiraMutation()
      const contextKey = getProviderRuntimeContextKey(get().settings)
      try {
        const result = await jiraConnect(defaultScopeSource(get().settings), args)
        if (
          result.ok &&
          isCurrentJiraMutation(requestGeneration) &&
          isCurrentJiraRuntimeContext(contextKey, get().settings)
        ) {
          set((state) =>
            jiraStatusUpdate(state, contextKey, { connected: true, viewer: result.viewer })
          )
          void get().checkJiraConnection()
        } else if (result.ok) {
          return {
            ok: false as const,
            error: translate(
              'auto.store.slices.jira.856083302c',
              'Jira connection was superseded by a newer request.'
            )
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

    testJiraConnection: async (siteId) => {
      const requestGeneration = beginJiraMutation()
      const contextKey = getProviderRuntimeContextKey(get().settings)
      try {
        const result = await jiraTestConnection(defaultScopeSource(get().settings), siteId)
        if (
          !isCurrentJiraMutation(requestGeneration) ||
          !isCurrentJiraRuntimeContext(contextKey, get().settings)
        ) {
          return result
        }
        const status = await jiraStatus(defaultScopeSource(get().settings))
        if (
          isCurrentJiraMutation(requestGeneration) &&
          isCurrentJiraRuntimeContext(contextKey, get().settings)
        ) {
          set((state) => jiraStatusUpdate(state, contextKey, status))
        }
        return result
      } catch (error) {
        return { ok: false as const, error: error instanceof Error ? error.message : 'Test failed' }
      }
    },

    selectJiraSite: async (siteId) => {
      const requestGeneration = beginJiraMutation()
      const contextKey = getProviderRuntimeContextKey(get().settings)
      const status = await jiraSelectSite(defaultScopeSource(get().settings), siteId)
      if (
        !isCurrentJiraMutation(requestGeneration) ||
        getProviderRuntimeContextKey(get().settings) !== contextKey
      ) {
        return
      }
      clearJiraInflightRequests()
      set((state) => jiraStatusUpdate(state, contextKey, status, EMPTY_JIRA_READ_CACHES))
    },

    disconnectJira: async (siteId) => {
      const requestGeneration = beginJiraMutation()
      const contextKey = getProviderRuntimeContextKey(get().settings)
      await jiraDisconnect(defaultScopeSource(get().settings), siteId)
      if (
        !isCurrentJiraMutation(requestGeneration) ||
        !isCurrentJiraRuntimeContext(contextKey, get().settings)
      ) {
        return
      }
      clearJiraInflightRequests()
      const status = await jiraStatus(defaultScopeSource(get().settings))
      if (
        !isCurrentJiraMutation(requestGeneration) ||
        !isCurrentJiraRuntimeContext(contextKey, get().settings)
      ) {
        return
      }
      set((state) =>
        jiraStatusUpdate(
          state,
          contextKey,
          status.connected ? status : { connected: false, viewer: null },
          EMPTY_JIRA_READ_CACHES
        )
      )
    }
  }
}
