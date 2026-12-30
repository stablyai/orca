import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { localPreflightContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { getLocalPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import {
  getProviderRuntimeContextKey,
  isEnvironmentRuntimeContextKey
} from '@/runtime/hosts/observations/provider-runtime-context'
import { useRef } from 'react'
import { getScreenSubmitShortcutLabel } from '@/lib/keyboard/screen-submit-shortcut'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'

export function useTaskPageStoreBindings() {
  const languageRevision = useUiLanguageRevision()
  const settings = useAppStoreKey('settings')
  const persistedUIReady = useAppStoreKey('persistedUIReady')
  const taskResumeState = useAppStoreKey('taskResumeState')
  const pageData = useAppStoreKey('taskPageData')
  const activeModal = useAppStoreKey('activeModal')
  const repos = useAppStoreKey('repos')
  const sshConnectionStates = useAppStoreKey('sshConnectionStates')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatusByEnvironmentId = useRuntimeStatusByEnvironmentId()
  const repoMap = useRepoMap()
  const allWorktrees = useAllWorktrees()
  // Eviction alone cannot restart fetch because its dependencies exclude workItemsCache.
  const workItemsInvalidationNonce = useAppStoreKey('workItemsInvalidationNonce')
  const linearStatus = useAppStoreKey('linearStatus')
  const linearStatusChecked = useAppStoreKey('linearStatusChecked')
  const linearStatusContextKey = useAppStoreKey('linearStatusContextKey')
  const preflightStatus = useAppStoreKey('preflightStatus')
  const preflightStatusChecked = useAppStoreKey('preflightStatusChecked')
  const preflightStatusContextKey = useAppStoreKey('preflightStatusContextKey')
  const preflightStatusLoading = useAppStoreKey('preflightStatusLoading')
  const folderWorkspaces = useAppStore((s) => selectFolderWorkspaces(s))
  const expectedPreflightContextKey = useAppStore((s) =>
    localPreflightContextKey(getLocalPreflightContext(s))
  )
  const jiraStatus = useAppStoreKey('jiraStatus')
  const jiraStatusChecked = useAppStoreKey('jiraStatusChecked')
  const jiraStatusContextKey = useAppStoreKey('jiraStatusContextKey')
  const matterStatus = useAppStoreKey('matterStatus')
  const matterStatusChecked = useAppStoreKey('matterStatusChecked')
  const matterStatusContextKey = useAppStoreKey('matterStatusContextKey')
  const providerRuntimeContextKey = getProviderRuntimeContextKey(settings)
  const providerRuntimeContextKeyRef = useRef(providerRuntimeContextKey)
  // Submit handlers must fence against the current provider context immediately.
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  providerRuntimeContextKeyRef.current = providerRuntimeContextKey
  const linearStatusCurrent = linearStatusContextKey === providerRuntimeContextKey
  const jiraStatusCurrent = jiraStatusContextKey === providerRuntimeContextKey
  const matterStatusCurrent = matterStatusContextKey === providerRuntimeContextKey
  const preflightStatusCurrent = preflightStatusContextKey === expectedPreflightContextKey
  // Why: the shared preflight follows the focused host; only a local one answers for desktop-owned repos.
  const preflightDescribesDesktop = !isEnvironmentRuntimeContextKey(expectedPreflightContextKey)
  const linearStatusReady = linearStatusCurrent && linearStatusChecked
  const jiraStatusReady = jiraStatusCurrent && jiraStatusChecked
  const matterStatusReady = matterStatusCurrent && matterStatusChecked
  const linearConnected = linearStatusCurrent && linearStatus.connected
  const jiraConnected = jiraStatusCurrent && jiraStatus.connected
  const matterConnected = matterStatusCurrent && matterStatus.connected === true
  const submitShortcutLabel = getScreenSubmitShortcutLabel()
  return {
    taskPage: {
      languageRevision,
      settings,
      persistedUIReady,
      taskResumeState,
      pageData,
      activeModal,
      submitShortcutLabel
    },
    repoCatalog: {
      repos,
      sshConnectionStates,
      sshTargetLabels,
      runtimeEnvironments,
      runtimeStatusByEnvironmentId,
      repoMap,
      allWorktrees,
      folderWorkspaces,
      workItemsInvalidationNonce
    },
    providerStatus: {
      linearStatus,
      linearStatusContextKey,
      preflightStatus,
      preflightStatusChecked,
      preflightStatusLoading,
      expectedPreflightContextKey,
      jiraStatus,
      jiraStatusContextKey,
      matterStatus,
      matterStatusChecked,
      matterStatusContextKey,
      matterStatusCurrent,
      matterStatusReady,
      matterConnected,
      providerRuntimeContextKey,
      providerRuntimeContextKeyRef,
      jiraStatusCurrent,
      preflightStatusCurrent,
      preflightDescribesDesktop,
      linearStatusReady,
      jiraStatusReady,
      linearConnected,
      jiraConnected
    }
  }
}
