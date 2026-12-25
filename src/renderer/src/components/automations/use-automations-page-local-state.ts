import { useCallback, useEffect, useRef, useState } from 'react'
import type { Automation } from '../../../../shared/automations/automation-definition'
import type {
  ExternalAutomationJob,
  ExternalAutomationManager
} from '../../../../shared/automations/external/external-automation'
import type { OrcaHooks } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import { useContextualTour } from '@/components/contextual-tours/use-contextual-tour'
import { useAppStore } from '@/store/index'
import type { AutomationDraft } from './authoring/AutomationEditorDialog'
import { AUTOMATION_DEFAULT_TIME } from './authoring/automation-draft-model'
import type { AutomationActionNotice } from './hosts/automation-row-action-dispatch'
import type { AutomationHostCatalogEntry } from './hosts/automation-host-catalog-types'
import type { AutomationCreateDestination } from './authoring/automation-create-destination'
import type { AutomationListRow } from './listing/automation-list-row-identity'
import {
  botListFilter,
  type AutomationListFilter,
  type AutomationListSort
} from './listing/automation-list-view'
import type {
  AutomationPaneTab,
  AutomationRunNotFound,
  AutomationRunNowPendingByRow,
  AutomationRunPageOrigin,
  AutomationsPageView
} from './automation-page-state'
import type { ExternalAutomationScope } from './external/external-automation-scope-client'
import type { SelectedAutomationRunHistoryOutcome } from './runs/use-selected-automation-run-history'
import type { AutomationsPageStoreState } from './use-automations-page-store-state'

/** React-owned values for the page; host/catalog state remains in dedicated hooks. */
export function useAutomationsPageLocalState(store: AutomationsPageStoreState) {
  const { defaultAgent, setSelectedId } = store
  const [automations, setAutomations] = useState<Automation[]>([])
  const [automationHostTargetKey, setAutomationHostTargetKey] = useState<string | null>(null)
  const [selectedAutomationRuns, setSelectedAutomationRuns] =
    useState<SelectedAutomationRunHistoryOutcome>({
      automationId: null,
      rowKey: null,
      ownerKey: null,
      authority: null,
      navigation: null,
      reloadToken: -1,
      runs: [],
      notice: null
    })
  const [runHistoryReloadToken, setRunHistoryReloadToken] = useState(0)
  const [runHistoryAcquisitionToken, setRunHistoryAcquisitionToken] = useState(0)
  const [failedAuthorityKeys, setFailedAuthorityKeys] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const [ownerAction, setOwnerAction] = useState<{
    notice: AutomationActionNotice
    host: AutomationHostCatalogEntry | null
  } | null>(null)
  const [editorNotice, setEditorNotice] = useState<
    (AutomationActionNotice & { validationDraft?: AutomationDraft }) | null
  >(null)
  const [editorNoticeHost, setEditorNoticeHost] = useState<AutomationHostCatalogEntry | null>(null)
  const [externalActionKey, setExternalActionKey] = useState<string | null>(null)
  const [rerunRunIdsInFlight, setRerunRunIdsInFlight] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const [isLoading, setIsLoading] = useState(true)
  // Set once the first listing settles, success or failure, so only that load shows the skeleton.
  const [hasCompletedInitialLoad, setHasCompletedInitialLoad] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [listSearchQuery, setListSearchQuery] = useState('')
  // Why: a bot's "All N automations" opens the list already narrowed, with no unfiltered frame.
  const [listFilter, setListFilter] = useState<AutomationListFilter>(() =>
    botListFilter(useAppStore.getState().automationsPageBotFilterRequest)
  )
  const [listSort, setListSort] = useState<AutomationListSort | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [editingAutomationId, setEditingAutomationId] = useState<string | null>(null)
  const [editingRowKey, setEditingRowKey] = useState<string | null>(null)
  const [editingDestination, setEditingDestination] = useState<{
    projectId: string
    destination: AutomationCreateDestination
  } | null>(null)
  const [editingHostStableKey, setEditingHostStableKey] = useState<string | null>(null)
  const moveCreationKeysRef = useRef(new Map<string, string>())
  const [relativeNow, setRelativeNow] = useState(() => Date.now())
  const [pageView, setPageView] = useState<AutomationsPageView>('automations')
  const [runPageOrigin, setRunPageOrigin] = useState<AutomationRunPageOrigin>('runs')
  const [runNotFound, setRunNotFound] = useState<AutomationRunNotFound | null>(null)
  const [runNowPending, setRunNowPending] = useState<AutomationRunNowPendingByRow>({})
  const [activePaneTab, setActivePaneTab] = useState<AutomationPaneTab>('overview')
  const [selectedAutomationRunPageId, setSelectedAutomationRunPageId] = useState<string | null>(
    null
  )
  const [selectedRowKey, setSelectedRowKey] = useState<string | null>(null)
  const [selectedExternalKey, setSelectedExternalKey] = useState<string | null>(null)
  const [isDetailOpen, setIsDetailOpen] = useState(false)
  const selectedRowKeyRef = useRef<string | null>(null)
  useEffect(() => {
    selectedRowKeyRef.current = selectedRowKey
  }, [selectedRowKey])
  const selectedExternalKeyRef = useRef<string | null>(null)
  useEffect(() => {
    selectedExternalKeyRef.current = selectedExternalKey
  }, [selectedExternalKey])

  const selectAutomationId = useCallback(
    (automationId: string | null): void => {
      setRunHistoryAcquisitionToken((token) => token + 1)
      setSelectedAutomationRunPageId(null)
      setSelectedRowKey(null)
      setSelectedId(automationId)
    },
    [setSelectedId]
  )
  const selectExternalKey = useCallback((externalKey: string | null): void => {
    setSelectedExternalKey(externalKey)
  }, [])
  const [targetEdited, setTargetEdited] = useState(false)
  const [draftAtOpen, setDraftAtOpen] = useState<AutomationDraft | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<AutomationListRow | null>(null)
  const [bulkDeleteTargets, setBulkDeleteTargets] = useState<AutomationListRow[] | null>(null)
  const [isBulkActionPending, setIsBulkActionPending] = useState(false)
  const [externalDeleteTarget, setExternalDeleteTarget] = useState<{
    manager: ExternalAutomationManager
    job: ExternalAutomationJob
    scope: ExternalAutomationScope
  } | null>(null)
  useContextualTour(
    'automations',
    !isLoading && !createOpen && !deleteTarget && !bulkDeleteTargets && !externalDeleteTarget,
    'automations_open'
  )
  const [dontAskDeleteAgain, setDontAskDeleteAgain] = useState(false)
  const editRequestRef = useRef(0)
  // Counts editors opened on screen; headless Migrate sessions do not count.
  const editorOpensRef = useRef(0)
  const deleteConfirmButtonRef = useRef<HTMLButtonElement>(null)
  const bulkDeleteConfirmButtonRef = useRef<HTMLButtonElement>(null)
  const bulkActionInFlightRef = useRef(false)
  const externalDeleteConfirmButtonRef = useRef<HTMLButtonElement>(null)
  const rerunRunIdsInFlightRef = useRef<Set<string>>(new Set())
  const workspaceNameCacheRef = useRef<Map<string, string>>(new Map())
  const setupDecisionPolicyDefaultRef = useRef<AutomationDraft['setupDecision']>(undefined)
  const setupDecisionDefaultSignatureRef = useRef<string | null>(null)
  const setupDecisionTouchedRef = useRef(false)
  const automationHookCheckPromisesRef = useRef<
    Map<string, Promise<{ hooks: OrcaHooks | null; ok: boolean }>>
  >(new Map())
  const [automationYamlHooksByRepoKey, setAutomationYamlHooksByRepoKey] = useState<
    Record<string, OrcaHooks | null>
  >({})
  const [draft, setDraft] = useState<AutomationDraft>({
    name: '',
    prompt: '',
    agentId: defaultAgent,
    extraAgentArgs: '',
    bot: null,
    projectId: '',
    workspaceMode: 'existing',
    workspaceId: '',
    baseBranch: '',
    setupDecision: undefined,
    reuseSession: false,
    precheckCommand: '',
    precheckTimeoutSeconds: '60',
    preset: 'weekdays',
    time: AUTOMATION_DEFAULT_TIME,
    dayOfWeek: '1',
    customSchedule: '',
    missedRunGraceMinutes: '720',
    savedSchedule: null,
    scheduleWarning: null
  })
  const draftRef = useRef(draft)
  // Keep async editor actions on the latest draft before they can run.
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  draftRef.current = draft

  return {
    automations,
    setAutomations,
    automationHostTargetKey,
    setAutomationHostTargetKey,
    selectedAutomationRuns,
    runHistoryAcquisitionToken,
    setRunHistoryAcquisitionToken,
    setSelectedAutomationRuns,
    runHistoryReloadToken,
    setRunHistoryReloadToken,
    failedAuthorityKeys,
    setFailedAuthorityKeys,
    ownerAction,
    setOwnerAction,
    editorNotice:
      editorNotice?.validationDraft && editorNotice.validationDraft !== draft ? null : editorNotice,
    setEditorNotice,
    editorNoticeHost,
    setEditorNoticeHost,
    externalActionKey,
    setExternalActionKey,
    rerunRunIdsInFlight,
    setRerunRunIdsInFlight,
    isLoading,
    setIsLoading,
    hasCompletedInitialLoad,
    setHasCompletedInitialLoad,
    isSaving,
    setIsSaving,
    listSearchQuery,
    setListSearchQuery,
    listFilter,
    setListFilter,
    listSort,
    setListSort,
    createOpen,
    setCreateOpen,
    editingAutomationId,
    setEditingAutomationId,
    editingRowKey,
    setEditingRowKey,
    editingDestination,
    setEditingDestination,
    editingHostStableKey,
    setEditingHostStableKey,
    moveCreationKeysRef,
    relativeNow,
    setRelativeNow,
    pageView,
    setPageView,
    runPageOrigin,
    setRunPageOrigin,
    runNotFound,
    setRunNotFound,
    runNowPending,
    setRunNowPending,
    activePaneTab,
    setActivePaneTab,
    selectedAutomationRunPageId,
    setSelectedAutomationRunPageId,
    selectedRowKey,
    setSelectedRowKey,
    selectedRowKeyRef,
    selectedExternalKey,
    setSelectedExternalKey,
    isDetailOpen,
    setIsDetailOpen,
    selectedExternalKeyRef,
    selectAutomationId,
    selectExternalKey,
    targetEdited,
    setTargetEdited,
    draftAtOpen,
    setDraftAtOpen,
    deleteTarget,
    setDeleteTarget,
    bulkDeleteTargets,
    setBulkDeleteTargets,
    isBulkActionPending,
    setIsBulkActionPending,
    externalDeleteTarget,
    setExternalDeleteTarget,
    dontAskDeleteAgain,
    setDontAskDeleteAgain,
    editRequestRef,
    editorOpensRef,
    deleteConfirmButtonRef,
    bulkDeleteConfirmButtonRef,
    bulkActionInFlightRef,
    externalDeleteConfirmButtonRef,
    rerunRunIdsInFlightRef,
    workspaceNameCacheRef,
    setupDecisionPolicyDefaultRef,
    setupDecisionDefaultSignatureRef,
    setupDecisionTouchedRef,
    automationHookCheckPromisesRef,
    automationYamlHooksByRepoKey,
    setAutomationYamlHooksByRepoKey,
    draft,
    setDraft,
    draftRef
  }
}

export type AutomationsPageLocalState = ReturnType<typeof useAutomationsPageLocalState>
