import { useCallback, useRef } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { getMobileWorkspaceLineageGroupKey } from '../../worktree/agent-lineage/mobile-workspace-lineage'
import {
  applyDesktopViewSettings,
  buildWorkspaceViewSettingsUpdate,
  createLegacyLineageTracker,
  INITIAL_MOBILE_VIEW,
  rowFiltersForView,
  type MobileViewPatch,
  type MobileViewState,
  type WorkspaceViewSettings
} from '../../worktree/workspace-list/workspace-view-settings'
import {
  changedWorkspaceRowFilters,
  NO_WORKSPACE_ROW_FILTERS
} from '../../../../src/shared/workspace-view/workspace-row-filters'
import {
  hostCardLayoutWrite,
  hostViewSettingsRead,
  hostViewSettingsWrite
} from '../host-screen-operations'
import {
  WORKSPACE_FILTER_UI_FIELDS,
  workspaceFilterSnapshot,
  workspaceSearchRowFlags
} from '../../../../src/shared/workspace-view/workspace-view-ui-fields'
import type { SearchFilterChange } from '../workspace-list/filtered-workspace-matches'
import { hostListSettingsRead } from './host-list-settings-operations'
import type {
  ProjectOrderBy,
  WorktreeCardProperty
} from '../../../../src/shared/ui-chrome/ui-chrome-types'
import { getWorktreeCardModeUpdates } from '../../../../src/shared/worktree/row-display/card-properties'
import type { HostScreenState } from '../use-host-screen-state'
import {
  applyCollapse,
  applyViewPatch,
  type PendingCardLayout,
  updatePendingLayout,
  toggleCardPropertyPatch,
  cardPresetEdits,
  withPendingViewChanges
} from './host-view-pending-changes'
import {
  useSwitchedHostPendingViewChanges,
  type PendingViewStatus
} from './use-host-pending-view-changes'
import { translate } from '../../i18n/mobile-i18n'
import type {
  FilterState,
  WorkspaceListItem
} from '../../worktree/workspace-list/workspace-list-types'

const NOTHING_PENDING: PendingViewStatus = { pending: [], stale: false }

type HostViewSettingsArgs = {
  client: RpcClient | null
  connState: ConnectionState
  state: HostScreenState
}

function useClearSearchFilters(
  { client, connState, state }: HostViewSettingsArgs,
  {
    localEditsRef,
    pending,
    applyViewState,
    refused,
    syncViewSettingsFromDesktop
  }: {
    localEditsRef: { current: number }
    pending: PendingViewStatus['pending']
    applyViewState: (view: MobileViewState) => void
    refused: () => void
    syncViewSettingsFromDesktop: () => Promise<void>
  }
) {
  const { clientRef, viewRef, setActionError } = state
  const inFlight = useRef<RpcClient | null>(null)
  return useCallback(
    async (
      { filters, projects, worktrees, headingAt, headingRows }: SearchFilterChange,
      isCurrent: () => boolean
    ) => {
      if (!client || connState !== 'connected' || inFlight.current === client) {
        return
      }
      const edit = localEditsRef.current
      const current = () => clientRef.current === client && localEditsRef.current === edit
      const filtersChanged = () =>
        Object.keys(changedWorkspaceRowFilters(state.view.filters, viewRef.current.filters))
          .length > 0
      if (!current() || client.getState() !== 'connected' || filtersChanged()) {
        return
      }
      // A pending layout edit can settle during either request. Only patch the filters.
      const revealedView = () => ({
        ...viewRef.current,
        filters: { ...viewRef.current.filters, ...filters }
      })
      const unconfirmed = () => {
        setActionError(
          translate(
            'hostScreen.viewSettings.filterChangeUnconfirmed',
            'Couldn’t confirm the filter change. Check your filters before trying again.'
          )
        )
        void syncViewSettingsFromDesktop()
      }
      if (
        pending.some(
          (change) =>
            change.kind === 'view' &&
            WORKSPACE_FILTER_UI_FIELDS.some((key) => key in change.payload)
        )
      ) {
        unconfirmed()
        return
      }
      inFlight.current = client
      try {
        const read = hostViewSettingsRead.interpret(await hostViewSettingsRead.request(client))
        if (!current() || !isCurrent() || client.getState() !== 'connected') {
          return
        }
        if (!read.accepted) {
          refused()
          return
        }
        const checkStatuses = !!headingAt && viewRef.current.groupBy === 'workspace-status'
        const expected = workspaceFilterSnapshot(read.value, checkStatuses)
        const desktop = applyDesktopViewSettings(INITIAL_MOBILE_VIEW, expected)
        if (
          filtersChanged() ||
          (checkStatuses &&
            (desktop.workspaceStatuses.length !== viewRef.current.workspaceStatuses.length ||
              desktop.workspaceStatuses.some(({ id, label }, index) => {
                const shown = viewRef.current.workspaceStatuses[index]
                return shown?.id !== id || shown.label !== label
              }))) ||
          (expected.groupBy !== undefined && desktop.groupBy !== viewRef.current.groupBy) ||
          Object.keys(
            changedWorkspaceRowFilters(
              rowFiltersForView(viewRef.current),
              rowFiltersForView(desktop)
            )
          ).length > 0
        ) {
          void syncViewSettingsFromDesktop()
          return
        }
        // Confirmation applies to this snapshot only. Never replay a clear on reconnect.
        const payload = buildWorkspaceViewSettingsUpdate({ filters }, revealedView())
        const reply = await hostViewSettingsWrite.request(client, {
          ...payload,
          ifWorkspaceSearch: {
            filters: expected,
            projects,
            ...(headingAt && { headingAt }),
            worktrees: [
              ...worktrees.map(({ key, row, relay, active, pinned }) => ({
                key,
                repoId: row.repoId,
                displayName: row.displayName,
                branch: row.branch,
                instanceId: row.worktreeInstanceId,
                active,
                pinned,
                ...(relay
                  ? { relay: { repo: row.repo, flags: workspaceSearchRowFlags(row, expected) } }
                  : {})
              })),
              ...(headingRows ?? [])
            ]
          }
        })
        if (!current()) {
          return
        }
        if (!reply.ok) {
          refused()
          return
        }
        if (filtersChanged() || client.getState() !== 'connected') {
          void syncViewSettingsFromDesktop()
          return
        }
        localEditsRef.current += 1
        applyViewState(revealedView())
      } catch {
        if (current()) {
          unconfirmed()
        }
      } finally {
        if (inFlight.current === client) {
          inFlight.current = null
        }
      }
    },
    [
      client,
      clientRef,
      connState,
      state.view.filters,
      viewRef,
      pending,
      localEditsRef,
      applyViewState,
      refused,
      setActionError,
      syncViewSettingsFromDesktop
    ]
  )
}

export function useHostViewSettings(args: HostViewSettingsArgs) {
  const { client, connState, state } = args
  const { clientRef, setActionError, setShowPinnedInGroups, setView, viewRef, rememberView } = state

  const localEditsRef = useRef(0)
  const pendingLayout = useRef<PendingCardLayout | null>(null)
  const legacyTrackerRef = useRef<ReturnType<typeof createLegacyLineageTracker> | null>(null)
  const pendingViewChanges = useSwitchedHostPendingViewChanges(client)
  const pendingChanges = pendingViewChanges?.controls ?? null

  const applyViewState = useCallback(
    (next: MobileViewState) => {
      viewRef.current = next
      setView(next)
      rememberView(next)
    },
    [rememberView]
  )

  const syncViewSettingsFromDesktop = useCallback(
    async (options: { resend?: boolean } = {}) => {
      if (!client || connState !== 'connected') {
        return
      }
      const requestClient = client
      const editsAtRequest = localEditsRef.current
      const opsAtRequest = pendingChanges?.lastOpId() ?? 0
      try {
        const [uiReply, settingsReply] = await Promise.all([
          hostViewSettingsRead.request(requestClient).catch(() => null),
          hostListSettingsRead.request(requestClient).catch(() => null)
        ])
        // Why the client, not the host id: a new host always arrives with a new client.
        if (clientRef.current !== requestClient) {
          return
        }
        const hostSettings = settingsReply
          ? hostListSettingsRead.interpret(settingsReply)
          : { accepted: false as const }
        if (hostSettings.accepted) {
          setShowPinnedInGroups(hostSettings.value.showPinnedWorktreesInGroups)
        }
        const uiRead = uiReply ? hostViewSettingsRead.interpret(uiReply) : null
        const read = uiRead?.accepted ? uiRead.value : undefined
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
        const ui = read as WorkspaceViewSettings | undefined
        // What the desktop had not answered when the read went out still shows as asked.
        const waiting =
          pendingChanges && ui
            ? pendingChanges.reconcile(ui, {
                resend: options.resend === true,
                sentByOpId: opsAtRequest
              })
            : []
        // Why skip after a local edit: this reply may predate it; the edit's own change event re-reads.
        if (localEditsRef.current !== editsAtRequest) {
          return
        }
        const clearedLegacy = ui
          ? (legacyTrackerRef.current ??= createLegacyLineageTracker()).sync(
              client,
              ui.collapsedGroups,
              (alias) => void pendingChanges?.sendCollapse(alias, false)
            )
          : []
        let next = ui
          ? withPendingViewChanges(
              applyDesktopViewSettings(viewRef.current, ui),
              waiting,
              ui.collapsedGroups
            )
          : viewRef.current
        for (const key of clearedLegacy) {
          next = applyCollapse(next, key, false)
        }
        if (hostSettings.accepted) {
          const { compactWorktreeCards, newCardStyle } = hostSettings.value
          next = { ...next, compactWorktreeCards, newCardStyle }
        }
        if (next !== viewRef.current) {
          applyViewState(next)
        }
      } catch {
        // Transient transport failure; retry on the next focus/connect.
      }
    },
    [client, connState, applyViewState, pendingChanges]
  )
  // A refusal undoes the change by re-reading what the desktop holds.
  const refused = useCallback(() => {
    setActionError(
      translate('hostScreen.viewSettings.desktopRejected', 'The desktop did not take that change.')
    )
    void syncViewSettingsFromDesktop()
  }, [setActionError, syncViewSettingsFromDesktop])

  const persistViewSettings = useCallback(
    (patch: MobileViewPatch, options: { cardLayoutPreset?: boolean } = {}) => {
      localEditsRef.current += 1
      const next = applyViewPatch(viewRef.current, patch)
      applyViewState(next)
      if (!client) {
        return
      }
      // Patch only touched fields so a stale mirror cannot revert another client’s sibling edits (STA-5781).
      const payload: WorkspaceViewSettings = buildWorkspaceViewSettingsUpdate(patch, next, options)
      if (Object.keys(payload).length === 0) {
        return
      }
      if (pendingChanges) {
        void pendingChanges
          .sendView(patch, payload)
          .then((outcome) => outcome === 'refused' && refused())
        return
      }
      void hostViewSettingsWrite.request(client, payload).catch(() => {})
    },
    [client, applyViewState, pendingChanges, refused]
  )

  const handleSortChange = useCallback(
    (value: MobileViewState['sortBy']) => {
      persistViewSettings({ sortBy: value })
    },
    [persistViewSettings]
  )

  const setFilter = useCallback(
    <Key extends keyof FilterState>(key: Key, value: FilterState[Key]) => {
      persistViewSettings({ filters: { [key]: value } })
    },
    [persistViewSettings]
  )

  const toggleRepoFilter = useCallback(
    (repoId: string) => {
      const current = viewRef.current.filters.filterRepoIds
      setFilter(
        'filterRepoIds',
        current.includes(repoId) ? current.filter((id) => id !== repoId) : [...current, repoId]
      )
    },
    [setFilter]
  )

  // Why every filter: Clear filters on the desktop resets them all, not only the ones shown here.
  const clearFilters = useCallback(() => {
    persistViewSettings({
      // Only what differs: an older host's strict ui.set refuses a key it does not know.
      filters: changedWorkspaceRowFilters(viewRef.current.filters, NO_WORKSPACE_ROW_FILTERS)
    })
  }, [persistViewSettings])

  const clearSearchFilters = useClearSearchFilters(args, {
    localEditsRef,
    pending: pendingViewChanges?.status.pending ?? NOTHING_PENDING.pending,
    applyViewState,
    refused,
    syncViewSettingsFromDesktop
  })

  const handleGroupChange = useCallback(
    (value: MobileViewState['groupBy']) => {
      persistViewSettings({ groupBy: value })
    },
    [persistViewSettings]
  )

  const setProjectOrderBy = useCallback(
    (value: ProjectOrderBy) => persistViewSettings({ projectOrderBy: value }),
    [persistViewSettings]
  )

  const toggleCardProperty = useCallback(
    (property: WorktreeCardProperty) => {
      const pending = pendingLayout.current
      const edits = pending?.client === client ? pending.edits : undefined
      persistViewSettings(toggleCardPropertyPatch(viewRef.current, property, edits))
    },
    [client, persistViewSettings]
  )

  // Layout presets also reset shown properties; write settings first so refusal cannot leave the other layout’s preset.
  const setCardLayout = useCallback(
    (layout: 'detailed' | 'compact') => {
      if (!client) {
        return
      }
      const compact = layout === 'compact'
      const pending = pendingLayout.current
      if (pending?.client === client) {
        updatePendingLayout(pending, compact)
        return
      }
      const choice: PendingCardLayout = { client, compact, edits: new Map() }
      pendingLayout.current = choice
      void (async () => {
        try {
          while (choice.compact !== viewRef.current.compactWorktreeCards) {
            const mode = choice.compact ? 'Compact' : 'Default'
            const { settings, ui } = getWorktreeCardModeUpdates(mode)
            const reply = await hostCardLayoutWrite.request(client, settings)
            if (
              clientRef.current !== client ||
              pendingLayout.current !== choice ||
              !hostCardLayoutWrite.interpret(reply).accepted
            ) {
              return
            }
            // Save the preset separately in case an older desktop refuses a newly added property.
            const patch = { ...settings, worktreeCardProperties: ui.worktreeCardProperties }
            persistViewSettings(patch, { cardLayoutPreset: true })
            const edits = cardPresetEdits(ui.worktreeCardProperties, choice.edits)
            if (edits) {
              persistViewSettings(edits)
            }
          }
        } catch {
          return
        } finally {
          if (pendingLayout.current === choice) {
            pendingLayout.current = null
          }
        }
      })()
    },
    [client, persistViewSettings]
  )

  const toggleCollapsed = useCallback(
    (key: string) => {
      // One section's change, so another device's edit to a sibling section is kept.
      if (pendingChanges && client) {
        const collapsed = !viewRef.current.collapsedGroups.includes(key)
        localEditsRef.current += 1
        applyViewState(applyCollapse(viewRef.current, key, collapsed))
        ;(legacyTrackerRef.current ??= createLegacyLineageTracker()).onToggle(
          client,
          key,
          collapsed,
          (alias) => void pendingChanges.sendCollapse(alias, false)
        )
        void pendingChanges.sendCollapse(key, collapsed).then((outcome) => {
          if (outcome === 'unavailable') {
            persistViewSettings({ collapsedGroups: [...viewRef.current.collapsedGroups] })
          } else if (outcome === 'refused') {
            refused()
          }
        })
        return
      }
      const next = new Set(viewRef.current.collapsedGroups)
      if (!next.delete(key)) {
        next.add(key)
      }
      persistViewSettings({ collapsedGroups: [...next] })
    },
    [client, applyViewState, persistViewSettings, pendingChanges, refused]
  )
  const toggleWorktreeLineage = useCallback(
    ({ row, view }: WorkspaceListItem) =>
      toggleCollapsed(view.lineageGroupKey ?? getMobileWorkspaceLineageGroupKey(row)),
    [toggleCollapsed]
  )

  return {
    clearFilters,
    clearSearchFilters,
    pendingViewChanges: pendingViewChanges?.status ?? NOTHING_PENDING,
    setCardLayout,
    setProjectOrderBy,
    toggleCardProperty,
    handleGroupChange,
    handleSortChange,
    syncViewSettingsFromDesktop,
    toggleCollapsed,
    setFilter,
    toggleRepoFilter,
    toggleWorktreeLineage
  }
}

export type HostViewSettings = ReturnType<typeof useHostViewSettings>
