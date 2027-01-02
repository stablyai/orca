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
import type { JiraSlice } from './jira-slice-contract'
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
import {
  defaultScopeSource,
  type DefaultScopeSource
} from '@/runtime/hosts/selection/default-creation-host'
import type { AppStoreGet, AppStoreSet } from '../../types'

type JiraMutation = 'connectJira' | 'testJiraConnection' | 'selectJiraSite' | 'disconnectJira'

/** Each mutation takes the host read when the user acted: the default can change while this chunk loads. */
type JiraConnectionActions = Pick<JiraSlice, 'checkJiraConnection' | 'readJiraStatus'> & {
  [K in JiraMutation]: (
    source: DefaultScopeSource,
    ...args: Parameters<JiraSlice[K]>
  ) => ReturnType<JiraSlice[K]>
}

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
  set: AppStoreSet,
  get: AppStoreGet
): JiraConnectionActions {
  return {
    checkJiraConnection: async () => {
      const contextKey = getProviderRuntimeContextKey(get().settings)
      const statusReadGeneration = nextJiraStatusReadGeneration()
      const mutationGeneration = currentJiraMutationGeneration()
      if (get().jiraStatusContextKey !== contextKey) {
        set({ jiraStatusChecked: false })
      }
      try {
        const status = await jiraStatus(defaultScopeSource(get().settings))
        if (
          mutationGeneration !== currentJiraMutationGeneration() ||
          !isCurrentJiraStatusRead(statusReadGeneration) ||
          getProviderRuntimeContextKey(get().settings) !== contextKey
        ) {
          return
        }
        const previous = get().jiraStatus
        if (get().jiraStatusContextKey !== contextKey || hasJiraStatusChanged(previous, status)) {
          set((state) => jiraStatusUpdate(state, contextKey, status))
        } else if (!get().jiraStatusChecked) {
          set({ jiraStatusChecked: true, jiraStatusContextKey: contextKey })
        }
      } catch {
        if (
          mutationGeneration !== currentJiraMutationGeneration() ||
          !isCurrentJiraStatusRead(statusReadGeneration) ||
          getProviderRuntimeContextKey(get().settings) !== contextKey
        ) {
          return
        }
        // A lost reply is not a sign-out, so keep what this host last reported.
        if (get().jiraStatusContextKey !== contextKey) {
          set((state) => jiraStatusUpdate(state, contextKey, { connected: false, viewer: null }))
        } else if (!get().jiraStatusChecked) {
          set({ jiraStatusChecked: true, jiraStatusContextKey: contextKey })
        }
      }
    },

    readJiraStatus: async (sourceContext) => jiraReadStatus(sourceContext),

    connectJira: async (source, args) => {
      const requestGeneration = beginJiraMutation()
      const contextKey = getProviderRuntimeContextKey(source.settings)
      try {
        const result = await jiraConnect(source, args)
        if (
          result.ok &&
          isCurrentJiraMutation(requestGeneration) &&
          isCurrentJiraRuntimeContext(contextKey, get().settings)
        ) {
          set((state) =>
            jiraStatusUpdate(
              state,
              contextKey,
              { connected: true, viewer: result.viewer },
              // It lacks the saved sites, so a failed read below must not keep it.
              { jiraStatusContextKey: null }
            )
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

    testJiraConnection: async (source, siteId) => {
      const requestGeneration = beginJiraMutation()
      const contextKey = getProviderRuntimeContextKey(source.settings)
      try {
        const result = await jiraTestConnection(source, siteId)
        if (
          !isCurrentJiraMutation(requestGeneration) ||
          !isCurrentJiraRuntimeContext(contextKey, get().settings)
        ) {
          return result
        }
        const status = await jiraStatus(source)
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

    selectJiraSite: async (source, siteId) => {
      const requestGeneration = beginJiraMutation()
      const contextKey = getProviderRuntimeContextKey(source.settings)
      const status = await jiraSelectSite(source, siteId)
      if (
        !isCurrentJiraMutation(requestGeneration) ||
        getProviderRuntimeContextKey(get().settings) !== contextKey
      ) {
        return
      }
      clearJiraInflightRequests()
      set((state) => jiraStatusUpdate(state, contextKey, status, EMPTY_JIRA_READ_CACHES))
    },

    disconnectJira: async (source, siteId) => {
      const requestGeneration = beginJiraMutation()
      const contextKey = getProviderRuntimeContextKey(source.settings)
      await jiraDisconnect(source, siteId)
      if (
        !isCurrentJiraMutation(requestGeneration) ||
        !isCurrentJiraRuntimeContext(contextKey, get().settings)
      ) {
        return
      }
      clearJiraInflightRequests()
      // The saved status and any read in flight predate the sign-out, so neither may outlast it.
      nextJiraStatusReadGeneration()
      set({ jiraStatusContextKey: null })
      const status = await jiraStatus(source)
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
