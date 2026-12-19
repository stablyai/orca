import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeHostStatusEntry
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useShallow } from '@/store/shallow'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSearchHit } from '../../../../../../shared/ai-vault/search/ai-vault-search-types'
import { lastVerifiedRuntimeStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { hasAiVaultSearchHitPath } from '../search/ai-vault-search-session'
import {
  aiVaultDeleteSupported,
  aiVaultRowDeleteReason,
  useAiVaultSessionDeleteAction
} from '../session-actions/ai-vault-session-delete-action'
import {
  aiVaultSessionDeleteTarget,
  aiVaultSessionRuntimeEnvironmentId
} from '../session-actions/ai-vault-session-deletability'
import type { useAiVaultOriginalPaneActions } from '../session-actions/ai-vault-original-pane-actions'
import { retainVaultSelection, selectableVaultSessions } from './ai-vault-bulk-selection'
import { buildVaultRows } from './ai-vault-virtual-rows'
import type { AiVaultSessionListGroup } from './ai-vault-session-filters'

type Selection = ReadonlyMap<string, AiVaultSession>

export type VaultBulkSelection = {
  selected: Selection
  candidates: Selection
  busy: boolean
  toggle: (id: string) => void
  selectAll: (checked: boolean) => void
  cancel: () => void
  remove: () => Promise<void>
}

export function useAiVaultBulkDelete({
  groups,
  collapsedGroups,
  searchHits,
  pending,
  paneActions,
  onDeleted,
  refresh
}: {
  groups: readonly AiVaultSessionListGroup[]
  collapsedGroups: ReadonlySet<string>
  searchHits?: ReadonlyMap<string, AiVaultSearchHit>
  pending: boolean
  paneActions: ReturnType<typeof useAiVaultOriginalPaneActions>
  onDeleted: (session: AiVaultSession) => void
  refresh: (options: { force: boolean }) => Promise<void>
}) {
  const { requestDelete, deleteConfirmedSession } = useAiVaultSessionDeleteAction({
    refresh,
    onDeleted
  })
  const vaultRows = useMemo(
    () => buildVaultRows(groups, collapsedGroups),
    [groups, collapsedGroups]
  )
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [picked, setPicked] = useState<Selection | null>(null)
  const [busy, setBusy] = useState(false)
  const active = picked !== null
  const hosts = useMemo(() => {
    const ids = new Set<string>()
    if (active) {
      for (const row of vaultRows) {
        const id = row.type === 'session' && aiVaultSessionRuntimeEnvironmentId(row.session)
        if (id) {
          ids.add(id)
        }
      }
    }
    return [...ids]
  }, [active, vaultRows])
  const subscribe = useCallback(
    (notify: () => void) => {
      const stops = hosts.map((id) => appRuntimeStatusSubscriptions().subscribeEntry(id, notify))
      return () => stops.forEach((stop) => stop())
    },
    [hosts]
  )
  const capabilitiesFor = useShallow(
    (ids: string[]) =>
      new Map(
        ids.map(
          (id) =>
            [id, lastVerifiedRuntimeStatus(readRuntimeHostStatusEntry(id))?.capabilities] as const
        )
      )
  )
  const capabilitiesByHost = useSyncExternalStore(subscribe, () => capabilitiesFor(hosts))
  const { isStructuredSessionOpen, getOriginalPaneTarget, getSessionLiveState } = paneActions
  const candidates = useMemo(() => {
    if (!active || pending) {
      return new Map<string, AiVaultSession>()
    }
    return selectableVaultSessions(vaultRows, (session) => {
      const hit = searchHits?.get(session.id)
      const environment = aiVaultSessionRuntimeEnvironmentId(session)
      const capabilities = environment ? capabilitiesByHost.get(environment) : undefined
      const host = { label: '', deleteSupported: aiVaultDeleteSupported(session, capabilities) }
      return (
        !aiVaultRowDeleteReason(session, host, !hit || hasAiVaultSearchHitPath(hit)) &&
        !isStructuredSessionOpen(session) &&
        !getOriginalPaneTarget(session) &&
        !getSessionLiveState(session)
      )
    })
  }, [
    vaultRows,
    pending,
    active,
    capabilitiesByHost,
    searchHits,
    isStructuredSessionOpen,
    getOriginalPaneTarget,
    getSessionLiveState
  ])

  const selected = picked && retainVaultSelection(picked, candidates)
  if (picked !== selected) {
    setPicked(selected)
  }
  const toggle = useLatestHandler((id: string) => {
    const session = candidates.get(id)
    if (busy || !selected || !session) {
      return
    }
    const next = new Map(selected)
    if (!next.delete(id)) {
      next.set(id, session)
    }
    setPicked(next)
  })
  const stillSelected = useLatestHandler((id: string) => selected?.has(id))
  const refreshList = useLatestHandler(refresh)
  const remove = async (): Promise<void> => {
    if (busy || !selected?.size) {
      return
    }
    // Pin all remote targets before opening the dialog, including hits without a listing revision.
    const state = useAppStore.getState()
    const batch = Array.from(selected, ([id, original]) => {
      const row = candidates.get(id) ?? original
      const { environmentId, pairingRevision } = aiVaultSessionDeleteTarget(row)
      return {
        session: { ...row, hostPairingRevision: pairingRevision },
        host: selectExecutionHostDisplayLabel(state, row.executionHostId),
        pinned: !environmentId || pairingRevision !== undefined
      }
    })
    setBusy(true)
    const run = async (): Promise<void> => {
      const confirmed = await confirm({
        title: t('aiVault.bulk.title', 'Delete {{count}} sessions?', {
          count: batch.length,
          defaultValue_one: 'Delete {{count}} session?'
        }),
        description: batch.some(({ session }) => !session.structuredSession)
          ? t(
              'aiVault.bulk.warning',
              'Deleted terminal sessions can no longer be resumed from the agent’s command line. This can’t be undone.'
            )
          : t('chats.delete.undone', "This can't be undone."),
        details: (
          <ul className="scrollbar-sleek max-h-40 overflow-y-auto text-xs">
            {batch.map(({ session, host }) => (
              <li key={session.id} className="wrap-anywhere">
                {host} · {session.title || session.sessionId}
              </li>
            ))}
          </ul>
        ),
        confirmLabel: t('common.delete', 'Delete'),
        confirmVariant: 'destructive',
        ignoresOpeningGesture: true
      })
      if (!confirmed) {
        return
      }
      const deleted = new Set<string>()
      let progress: string | number | undefined
      let lastUpdate = performance.now()
      for (let index = 0; index < batch.length; index++) {
        const { session, pinned } = batch[index]
        if (performance.now() - lastUpdate > 250) {
          lastUpdate = performance.now()
          progress = toast.loading(
            t('aiVault.bulk.progress', 'Deleting {{current}} of {{total}}…', {
              current: index + 1,
              total: batch.length
            }),
            { id: progress }
          )
        }
        if (
          pinned &&
          stillSelected(session.id) &&
          (await deleteConfirmedSession(session).catch(() => false))
        ) {
          deleted.add(session.id)
        }
      }
      if (progress !== undefined) {
        toast.dismiss(progress)
      }
      if (deleted.size > 0) {
        void refreshList({ force: true })
      }
      if (deleted.size === batch.length) {
        setPicked(null)
        toast.success(
          t('aiVault.bulk.success', 'Deleted {{count}} sessions', {
            count: deleted.size,
            defaultValue_one: 'Deleted {{count}} session'
          })
        )
      } else {
        setPicked((current) => current && new Map([...current].filter(([id]) => !deleted.has(id))))
        toast.error(
          t(
            'aiVault.bulk.partial',
            'Deleted {{deleted}} of {{total}} sessions. {{remaining}} could not be deleted.',
            {
              deleted: deleted.size,
              total: batch.length,
              remaining: batch.length - deleted.size
            }
          )
        )
      }
    }
    await run().finally(() => setBusy(false))
  }
  const selection: VaultBulkSelection | null = selected && {
    selected,
    candidates,
    busy,
    toggle,
    remove,
    selectAll: (checked) => setPicked(checked ? candidates : new Map()),
    cancel: () => setPicked(null)
  }
  const onKeyDownCapture = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (
      event.key === 'Escape' &&
      selection &&
      !busy &&
      event.target instanceof Node &&
      event.currentTarget.contains(event.target)
    ) {
      event.stopPropagation()
      event.preventDefault()
      selection.cancel()
    }
  }
  return {
    selection,
    start: () => setPicked(new Map()),
    requestDelete,
    vaultRows,
    onKeyDownCapture
  }
}
