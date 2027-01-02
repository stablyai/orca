import { useAutomationSetupConsent } from './use-automation-setup-consent'
import { OrcaHookTrustDrawer } from '../components/hook-trust/OrcaHookTrustDrawer'
import { automationOwnedBy, automationRunScope, useAutomationRuns } from './use-automation-runs'
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useAutomationCreateAttempt } from './use-automation-create-attempt'
import { ScrollView, View, type ScrollViewInstance } from 'react-native'
import { RefreshControl } from '../components/list/RefreshControl'
import { useAskedRefresh } from '../components/list/use-asked-refresh'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useAutomationPageStack, useOpenAutomation } from './use-automation-page-stack'
import { useRouteShown } from '../navigation/route-shown'
import { AutomationPages } from './AutomationPages'
import { SearchScroll } from '../components/list/SearchScroll'
import { dragDismissesKeyboard } from '../platform/keyboard/drag-dismisses-keyboard'
import { scrollListToTop } from '../components/list/scroll-to-top'
import { useTabPlaces } from '../components/list/use-tab-places'
import {
  AutomationCatalogNotes,
  automationListBar,
  automationRootedListBar,
  AutomationTabs,
  type AutomationHeaderBar
} from './AutomationControls'
import { AutomationList, AutomationListBar, useAutomationListSearch } from './AutomationList'
import { AutomationDetail, AutomationRunNowBar, automationDetailBar } from './AutomationDetail'
import { AutomationEditorSheet, type AutomationEditorRequest } from './AutomationEditorSheet'
import { leaveThrough, type AutomationLeaveSlot } from './AutomationEditorNavigation'
import {
  AutomationRecentRuns,
  AutomationRunsBar,
  AutomationRunsView,
  useAutomationRunFilters
} from './AutomationRunList'
import { AutomationsOfflineState, useAutomationsAway } from './AutomationsOffline'
import { RouteOfflineBanner } from '../components/host-connection/RouteOfflineBanner'
import { TransientToast, useTransientToast } from '../components/feedback/TransientToast'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { AutomationRunDetails, automationRunBar } from './AutomationRunDetails'
import type { MobileAutomationRow, MobileAutomationRun } from './automation-reply-schema'
import {
  automationDeleteWrite,
  automationRunWrite,
  automationShowRead,
  automationUpdateWrite
} from './automation-operations'
import { automationUpdateParams, type AutomationDraft } from './automation-draft'
import type { AutomationTargets } from './automation-target-inventory'
import { useAutomationCatalog, useStartOnAutomation } from './use-automation-catalog'
import { useAutomationSwitches } from './use-automation-switches'
import { useAutomationTargets } from './use-automation-targets'
import { useStartOnRun } from './use-start-on-run'
import { automationEditorDraftKey, dropAutomationEditorDraft } from './automation-editor-draft-row'
import { automationStylesSheet as stylesSheet } from './automation-styles'
import { useAutomationProjectNames } from './use-automation-project-names'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useThemedStyles } from '../theme/themed-styles'
import { LoadedContent } from '../components/motion/LoadedContent'
import { MobileAgentHostContext, mobileAgentHostKey } from '../agents/mobile-agent-host-context'

const ACTION_OPTIONS = { failWhenDisconnected: true }

export function AutomationManager(props: {
  client: RpcClient | null
  hostId: string
  hostName: string
  executionHost?: ExecutionHostId
  /** The selected server is known and can't be reached. */
  serverDown?: boolean
  /** Reopened by a launch on the server it was left on, so its first read is not the user's. */
  reopened?: boolean
  /** Opens on a new automation's editor, shown once the catalog loads; read on mount only. */
  startInEditor?: boolean
  /** Opens on this automation and its runs once the catalog lists it; read on mount only. */
  startOnAutomation?: string
  /** Opens on this run of startOnAutomation, Back leaving the screen; read on mount only. */
  startOnRun?: string
  /** Opens on the Runs list instead, of startOnAutomation alone when given; read on mount only. */
  startOnRuns?: boolean
  /** Each page's bar; the list's carries the Automations / Runs switch as its accessory. */
  renderHeader?: (tabs: ReactNode, bar: AutomationHeaderBar) => ReactNode
  /** Filled while the editor is open, so tab and host switches ask before dropping its edits. */
  leaveGuard?: AutomationLeaveSlot
  /** Opened on a target (an automation, a new one, the runs): leaving it leaves the screen, never
   *  shows the list. */
  leave?: () => void
  /** An automation's All runs, a page of its own over it. */
  onOpenRuns: (automationId: string) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const opening = props.reopened ? null : ''
  const catalog = useAutomationCatalog(props.hostId, props.client, props.executionHost, {
    tap: opening
  })
  // Runs of one automation wait for the catalog to scope them, so no unscoped read goes out first.
  const startTab = props.startOnRuns && !props.startOnAutomation ? 'runs' : 'automations'
  const [tab, setTab] = useState<'automations' | 'runs'>(startTab)
  const onLeave = props.leave
  const stack = useAutomationPageStack(() => setTab('automations'), onLeave)
  const { opened, openedRun, detailVisit, openDetail, openRun, openDetailRun } = stack
  // Kept while the sheet slides away, so it leaves with what it showed.
  const [editor, setEditor] = useState<AutomationEditorRequest | null>(
    props.startInEditor ? { key: 0 } : null
  )
  const [editorOpen, setEditorOpen] = useState(props.startInEditor === true)
  // A saved edit closes the sheet onto the automation it saved.
  function closeOn(saved: MobileAutomationRow) {
    setEditorOpen(false)
    openDetail(saved)
  }
  function openEditor(request: Omit<AutomationEditorRequest, 'key'>) {
    // The sheet shows the page's last failure, so an older one shouldn't greet it.
    catalog.setError(null)
    setEditor((current) => ({ ...request, key: (current?.key ?? 0) + 1 }))
    setEditorOpen(true)
  }
  const runFilters = useAutomationRunFilters(catalog.rows)
  const listSearch = useAutomationListSearch(catalog, tab)
  const list = useRef<ScrollViewInstance>(null)
  const { outcome, query } = runFilters
  const tabPlaces = useTabPlaces(
    list,
    tab,
    tab === 'runs' ? JSON.stringify([runFilters.scope, outcome, query]) : listSearch.query
  )
  const runsFilter = JSON.stringify([runFilters.scope, outcome])
  useLayoutEffect(() => {
    list.current?.scrollTo({ y: 0, animated: false })
  }, [runsFilter])
  const toast = useTransientToast()
  const insets = useSafeAreaInsets()
  const startRun = useStartOnRun(
    props.client,
    props.startOnRun,
    (run, scope) => openRun(run, scope, true),
    (row) => openDetail(row, false)
  )
  const unlisted = useStartOnAutomation(catalog, props.startOnAutomation, (row) =>
    props.startOnRuns ? showRuns(row.automation.id) : startRun.open(row)
  )
  const missing = unlisted || stack.dropped !== null
  const createAttempt = useAutomationCreateAttempt(
    catalog,
    editorOpen && editor !== null && !editor.row,
    (saved, initialDraft, openExisting, initialTextStarts) => {
      catalog.setError(null)
      if (!initialDraft && !openExisting) {
        closeOn(saved)
        return
      }
      openDetail(saved)
      openEditor({ row: saved, initialDraft, initialTextStarts })
    },
    (id) => automationEditorDraftKey(props.hostId, props.executionHost, id)
  )
  const setupConsent = useAutomationSetupConsent(props.client, props.executionHost)
  const projectName = useAutomationProjectNames(
    props.hostId,
    props.client,
    props.executionHost === undefined
  )
  const away = useAutomationsAway(
    {
      hostId: props.hostId,
      client: props.client,
      server: props.executionHost !== undefined,
      serverDown: props.serverDown === true
    },
    catalog
  )
  const disabled = !catalog.connected || catalog.busy
  const row = useOpenAutomation(stack, catalog, onLeave !== undefined)
  // A server may be asleep until something of it is opened; an open editor reads for itself.
  const held = useAutomationTargets(
    props.client,
    catalog.loaded && !editorOpen && (!props.executionHost || row !== null)
  )
  const rowScope = useMemo(() => (row ? automationRunScope(row) : null), [row])
  const { scope } = runFilters
  const selectRun = useCallback((run: MobileAutomationRun) => openRun(run, scope), [openRun, scope])
  const selectRecentRun = useCallback(
    (run: MobileAutomationRun) => openDetailRun(detailVisit(), run, rowScope),
    [detailVisit, openDetailRun, rowScope]
  )
  const history = useAutomationRuns(
    props.client,
    openedRun ? openedRun.scope : row ? rowScope : scope,
    catalog.revision,
    catalog.connected,
    openedRun?.run,
    // A rooted page covered by its pushed runs page stops reading runs until it shows again.
    useRouteShown() && (row !== null || openedRun !== null || tab === 'runs'),
    row || tab !== startTab ? tab : opening
  )
  function showRuns(automationId: string) {
    runFilters.selectAutomation(automationId)
    setTab('runs')
  }
  const switches = useAutomationSwitches(catalog, {
    saved: (automation) =>
      stack.setOpened((current) =>
        current?.automation.id === automation.id ? { ...current, automation } : current
      ),
    failed: (title, reason) => toast.showToast({ message: `${title}\n${reason}`, failure: true })
  })
  async function runNow(selected: MobileAutomationRow): Promise<boolean> {
    let accepted = false
    const visit = detailVisit()
    await catalog.perform(
      selected.automation.id,
      async (client) =>
        automationRunWrite.interpret(
          await automationRunWrite.request(client, automationOwnedBy(selected), ACTION_OPTIONS)
        ),
      ({ run }) => {
        accepted = true
        openDetailRun(visit, run, automationRunScope(selected))
      }
    )
    return accepted
  }
  function remove(selected: MobileAutomationRow) {
    void catalog.perform(
      selected.automation.id,
      async (client) =>
        automationDeleteWrite.interpret(
          await automationDeleteWrite.request(client, automationOwnedBy(selected), ACTION_OPTIONS)
        ),
      () => {
        catalog.setRows((previous) =>
          previous.filter((entry) => entry.automation.id !== selected.automation.id)
        )
        if (runFilters.scope?.automationId === selected.automation.id) {
          runFilters.selectAutomation('')
        }
        setTab('automations')
        stack.leaveRemoved()
      }
    )
  }
  function save(draft: AutomationDraft, original: AutomationDraft, targets: AutomationTargets) {
    const editing = editor?.row
    void catalog.perform(
      editing?.automation.id ?? null,
      async (client, current) => {
        if (editing) {
          const prepared = await setupConsent.prepare(client, draft, targets, current, original)
          if (!prepared || !current()) {
            return null
          }
          let currentPrecheck: Pick<MobileAutomationRow['automation'], 'precheck'> | undefined
          if (
            prepared.precheckCommand !== original.precheckCommand ||
            prepared.precheckTimeout !== original.precheckTimeout
          ) {
            const reply = await automationShowRead.request(
              client,
              automationOwnedBy(editing),
              ACTION_OPTIONS
            )
            currentPrecheck = automationShowRead.interpret(reply).automation
          }
          // The reread can outlive the editor; never write after its authority has moved on.
          if (!current()) {
            return null
          }
          const params = automationUpdateParams(
            editing.automation.id,
            prepared,
            original,
            targets,
            currentPrecheck
          )
          const result = automationUpdateWrite.interpret(
            await automationUpdateWrite.request(
              client,
              { ...params, expectedOwner: automationOwnedBy(editing).expectedOwner },
              ACTION_OPTIONS
            )
          )
          return {
            automation: result.automation,
            item: params.destination
              ? { automationId: result.automation.id, selector: params.destination.selector }
              : editing.item
          }
        }
        const { capabilities } = catalog
        const prepare = () => setupConsent.prepare(client, draft, targets, current)
        await createAttempt.submit(client, draft, original, targets, capabilities, current, prepare)
        return null
      },
      (saved) => {
        if (!saved) {
          return
        }
        const id = saved.automation.id
        dropAutomationEditorDraft(props.hostId, props.executionHost, id)
        catalog.setRows((rows) => [...rows.filter((row) => row.automation.id !== id), saved])
        closeOn(saved)
      }
    )
  }
  const tabs = onLeave ? null : (
    <AutomationTabs
      selected={tab}
      onSelect={(next) =>
        next === tab
          ? scrollListToTop(list.current)
          : leaveThrough(props.leaveGuard, () => {
              stack.clearBeside()
              setTab(next)
            })
      }
      disabled={catalog.busy}
    />
  )
  const create = () => {
    createAttempt.reset()
    openEditor({})
  }
  const header = (bar: AutomationHeaderBar) => (
    <>
      {props.renderHeader ? props.renderHeader(tabs, bar) : bar.page ? null : tabs}
      <RouteOfflineBanner
        host={{ name: props.hostName, client: props.client, down: props.serverDown }}
        hasData={catalog.loaded}
        // Runs have reads of their own.
        asOf={tab === 'runs' ? null : catalog.revision}
        // Change notices keep the paired computer's list current; a server's is polled.
        live={props.executionHost === undefined}
      />
    </>
  )
  const runsTab = tab === 'runs'
  // A target a cached list didn't have yet stays unresolved while reads fail, so it offers Retry too.
  const pending = !!onLeave && !!props.startOnAutomation && !missing && !opened && !openedRun
  const loadFailed = catalog.error !== null && (!catalog.loaded || (pending && !runsTab))
  const listed = catalog.loaded && (missing || !startRun.reading)
  const barHeight = runsTab ? runFilters.barHeight : listSearch.barHeight
  const notes = (failedLoad: boolean, error = catalog.error) => (
    <AutomationCatalogNotes
      error={error}
      hostOutdated={catalog.hostOutdated}
      failedLoad={failedLoad}
      onRetry={disabled ? null : () => void catalog.refresh(true)}
    />
  )
  // The bar's height counts the bottom inset the screen already pads.
  const covered = barHeight === null ? null : Math.max(barHeight - insets.bottom, 0)
  // Opened on one automation, only its All runs shows here.
  const listBar: AutomationHeaderBar = onLeave
    ? automationRootedListBar(runsTab, runFilters.automationName, onLeave, t)
    : automationListBar(stack, disabled || !catalog.loaded, create)
  const [pulling, pull] = useAskedRefresh(() =>
    runsTab ? history.reload() : catalog.refresh(true)
  )
  const [detailPulling, pullDetail] = useAskedRefresh(() => catalog.refresh(true))
  const listPage = (
    <View style={styles.screen}>
      {header(listBar)}
      <ScrollView
        ref={list}
        {...tabPlaces}
        style={styles.screen}
        contentContainerStyle={[styles.grouped, covered !== null && { paddingBottom: covered }]}
        keyboardShouldPersistTaps="handled"
        {...dragDismissesKeyboard()}
        refreshControl={
          <RefreshControl refreshing={pulling} onRefresh={pull} enabled={!disabled} />
        }
      >
        {notes(loadFailed)}
        {loadFailed ? null : away && !(runsTab ? catalog.loaded || history.loaded : listed) ? (
          <AutomationsOfflineState away={away} hostName={props.hostName} runs={runsTab} />
        ) : runsTab ? (
          <AutomationRunsView
            query={runFilters.query}
            outcome={runFilters.outcome}
            history={history}
            hostName={props.hostName}
            connected={catalog.connected}
            live={!stack.listCovered}
            onSelect={selectRun}
          />
        ) : (
          <LoadedContent key={listed ? 'loaded' : 'waiting'} style={{ flexGrow: 1 }}>
            <AutomationList
              focused={onLeave ? { missing } : undefined}
              // A page opened on a target lists nothing, so there is nothing to index for search.
              rows={onLeave ? [] : catalog.rows}
              loaded={listed}
              search={listSearch}
              disabled={disabled}
              connected={catalog.connected}
              projectName={projectName}
              onCreate={create}
              onOpen={(selected) => openDetail(selected)}
              enabledOf={switches.enabledOf}
              onToggle={switches.toggle}
            />
          </LoadedContent>
        )}
      </ScrollView>
      <SearchScroll key={tab} query={runsTab ? runFilters.query : listSearch.query} list={list} />
      {runsTab && !loadFailed ? (
        <AutomationRunsBar filters={runFilters} rows={catalog.rows} />
      ) : null}
      {onLeave ? null : <AutomationListBar search={listSearch} covered={stack.listCovered} />}
      <TransientToast
        message={stack.pageBeside ? null : toast.message}
        bottomInset={covered ?? 0}
      />
    </View>
  )
  const runPage = openedRun ? (
    <View style={styles.screen}>
      {header(
        automationRunBar(history.selected ?? openedRun.run, stack.leaveRun, toast.showToast, t)
      )}
      <AutomationRunDetails
        run={openedRun.run}
        client={props.client}
        hostId={props.hostId}
        executionHost={props.executionHost}
        connected={catalog.connected}
        history={history}
        notes={notes(false, catalog.errorFor(openedRun.run.automationId))}
        toast={toast.message}
      />
    </View>
  ) : null
  const detailPage = row ? (
    <View style={styles.screen}>
      {header(
        automationDetailBar(
          { ...row, automation: { ...row.automation, enabled: switches.enabledOf(row) } },
          stack.leaveDetail,
          {
            disabled,
            onEdit: () => openEditor({ row }),
            onRuns: () => props.onOpenRuns(row.automation.id),
            onDelete: () => remove(row)
          },
          t,
          intlLocale
        )
      )}
      <ScrollView
        style={styles.screen}
        contentContainerStyle={styles.grouped}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={detailPulling} onRefresh={pullDetail} enabled={!disabled} />
        }
      >
        {notes(false, catalog.errorFor(row.automation.id))}
        <AutomationDetail
          row={row}
          held={held}
          enabled={switches.enabledOf(row)}
          connected={catalog.connected}
          disabled={disabled}
          projectName={projectName(row.automation)}
          onToggle={(enabled) => switches.toggle(row, enabled)}
          onEdit={(section) => openEditor(row.automation.bot ? { row } : { row, section })}
        />
        <AutomationRecentRuns
          history={history}
          hostName={props.hostName}
          connected={catalog.connected}
          live={!stack.detailCovered}
          onSelect={selectRecentRun}
        />
      </ScrollView>
      <View>
        <TransientToast message={toast.message} bottomInset={0} />
      </View>
      <AutomationRunNowBar
        disabled={disabled || row.item.selector.kind === 'orphan'}
        onRun={() => runNow(row)}
      />
    </View>
  ) : null
  const agentHost = mobileAgentHostKey(props.hostId, props.executionHost)
  return (
    <MobileAgentHostContext.Provider value={agentHost}>
      <AutomationPages
        stack={stack}
        onNew={disabled || !catalog.loaded ? null : create}
        inView={{ tab, catalog, listSearch, runFilters, history }}
        list={listPage}
        detail={detailPage}
        run={runPage}
      />
      <AutomationEditorSheet
        request={editor}
        open={editorOpen}
        client={props.client}
        hostId={props.hostId}
        executionHost={props.executionHost}
        catalog={{ ...catalog, error: catalog.saveError }}
        held={held}
        leaveGuard={props.leaveGuard}
        onDraftChange={createAttempt.observeDraft}
        // A new automation dropped before it saved leaves nothing here to go back to.
        onClose={onLeave && !opened ? onLeave : () => setEditorOpen(false)}
        onAfterClose={(key) => setEditor((current) => (current?.key === key ? null : current))}
        onSave={save}
        onBotSaved={(saved) => {
          catalog.setRows((rows) =>
            rows.map((entry) => (entry.automation.id === saved.automation.id ? saved : entry))
          )
          void catalog.refresh()
          closeOn(saved)
        }}
        createConflict={createAttempt.conflict}
      >
        <OrcaHookTrustDrawer {...setupConsent.drawer} />
      </AutomationEditorSheet>
    </MobileAgentHostContext.Provider>
  )
}
