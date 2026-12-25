import { useMemo } from 'react'
import { createAutomationManagementActions } from './authoring/automation-management-actions'
import { createAutomationRunActions } from './runs/automation-run-actions'
import { createAutomationRunWorkspaceAction } from './runs/automation-run-workspace-action'
import { createAutomationSaveAction } from './authoring/automation-save-action'
import { useAutomationDraftEffects } from './authoring/use-automation-draft-effects'
import { useAutomationEditorActions } from './authoring/use-automation-editor-actions'
import { useAutomationMigrateAction } from './authoring/use-automation-migrate-action'
import { useAutomationRunPageState } from './runs/use-automation-run-page-state'
import { useAutomationsPageEscape } from './use-automations-page-escape'
import { useAutomationsPageListState } from './listing/use-automations-page-list-state'
import { useAutomationsPageLocalState } from './use-automations-page-local-state'
import { useAutomationsPageDestinationState } from './authoring/use-automations-page-destination-state'
import { useAutomationsPageDestinationForm } from './authoring/use-automations-page-destination-form'
import { useAutomationsPagePresentationState } from './use-automations-page-presentation-state'
import { useAutomationsPageRefresh } from './use-automations-page-refresh'
import { useAutomationsPageSetupState } from './authoring/use-automations-page-setup-state'
import { useAutomationsPageStoreState } from './use-automations-page-store-state'
import { useExternalAutomationActions } from './external/use-external-automation-actions'
import { useAutomationRunsDashboard } from './runs/use-automation-runs-dashboard'
import { createAutomationsPageNavigation } from './automations-page-navigation'
import { useAutomationsPageBotFilterRequest } from './use-automations-page-bot-filter-request'

export function useAutomationsPageController({
  processPendingNavigation = true,
  enableContextualTour = true
}: { processPendingNavigation?: boolean; enableContextualTour?: boolean } = {}) {
  const store = useAutomationsPageStoreState()
  const local = useAutomationsPageLocalState(store, { enableContextualTour })
  const list = useAutomationsPageListState({ store, local })
  const destination = useAutomationsPageDestinationState({ store, local, list })
  const runsDashboard = useAutomationRunsDashboard({
    enabled: local.pageView === 'runs',
    rows: list.visibleRows,
    context: destination.automationDispatchContext,
    legacyTarget: destination.automationHostTargetFor,
    authorityForRow: destination.automationAuthorityForRow,
    reloadToken: local.runHistoryReloadToken
  })
  const destinationForm = useAutomationsPageDestinationForm({
    store,
    local,
    list,
    base: destination
  })
  const setup = useAutomationsPageSetupState({
    store,
    local,
    list,
    draftRepos: destinationForm.dialogRepos
  })
  const runPage = useAutomationRunPageState({ store, local, list, setup, processPendingNavigation })
  const presentation = useAutomationsPagePresentationState({
    store,
    local,
    list,
    destination,
    destinationForm
  })
  const pageRefresh = useAutomationsPageRefresh({
    store,
    local,
    list,
    destination,
    processPendingNavigation
  })
  const draftEffects = useAutomationDraftEffects({
    local,
    setup,
    destination,
    destinationForm,
    pageRefresh
  })
  const editorActions = useAutomationEditorActions({
    store,
    local,
    destination,
    destinationForm
  })
  const saveContext = { store, local, list, setup, destination, destinationForm, pageRefresh }
  const saveAutomation = createAutomationSaveAction(saveContext)
  const migrateAction = useAutomationMigrateAction(saveContext, editorActions)
  const actionContext = {
    store,
    local,
    list,
    setup,
    destination,
    destinationForm,
    presentation,
    pageRefresh
  }
  const managementActions = createAutomationManagementActions(actionContext)
  const runActions = createAutomationRunActions(actionContext)
  const externalActions = useExternalAutomationActions(actionContext)
  const openRunWorkspace = createAutomationRunWorkspaceAction(actionContext)
  const { setPendingAutomationRunNavigation } = store
  const {
    setPageView,
    setIsDetailOpen,
    setActivePaneTab,
    setSelectedAutomationRunPageId,
    setRunPageOrigin,
    setRunNotFound,
    selectExternalKey,
    setListSearchQuery
  } = local
  const { selectAutomationRow } = list
  const selectHost = list.hostCatalog.selectHost
  const navigation = useMemo(
    () =>
      createAutomationsPageNavigation({
        store: { setPendingAutomationRunNavigation },
        local: {
          setPageView,
          setIsDetailOpen,
          setActivePaneTab,
          setSelectedAutomationRunPageId,
          setRunPageOrigin,
          setRunNotFound,
          selectExternalKey,
          setListSearchQuery
        },
        selectAutomationRow,
        // The Runs page always spans every host, as the Runs tab sets it.
        showAllHosts: () => selectHost({ kind: 'all' })
      }),
    [
      selectHost,
      selectAutomationRow,
      selectExternalKey,
      setListSearchQuery,
      setActivePaneTab,
      setIsDetailOpen,
      setPageView,
      setPendingAutomationRunNavigation,
      setRunNotFound,
      setRunPageOrigin,
      setSelectedAutomationRunPageId
    ]
  )
  const back = useAutomationsPageEscape({
    store,
    local,
    navigation,
    automationName: list.selected?.name
  })
  useAutomationsPageBotFilterRequest({
    local,
    navigation,
    selectHost
  })

  return {
    store,
    local,
    list,
    destination,
    runsDashboard,
    destinationForm,
    setup,
    runPage,
    presentation,
    pageRefresh,
    draftEffects,
    editorActions,
    saveAutomation,
    migrateAction,
    managementActions,
    runActions,
    externalActions,
    openRunWorkspace,
    back,
    navigation
  }
}

export type AutomationsPageController = ReturnType<typeof useAutomationsPageController>
