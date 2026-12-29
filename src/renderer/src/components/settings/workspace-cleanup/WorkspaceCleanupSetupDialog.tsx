import { useMemo, useState } from 'react'
import { Trans } from 'react-i18next'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useMountedRef } from '@/hooks/useMountedRef'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { formatBytes } from '../../../../../shared/text/format-bytes'
import {
  GENERAL_WORKSPACE_CLEANUP_RULE_KEYS,
  hasEnabledGeneralWorkspaceCleanupRule,
  normalizeWorkspaceCleanupRules,
  type WorkspaceCleanupRules
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type {
  WorkspaceCleanupPreview,
  WorkspaceCleanupPreviewRow
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { getSettingsTitleTargetId } from '../section-layout/settings-target-highlight'
import { applyWorkspaceCleanupRules } from './workspace-cleanup-apply-result'
import { useWorkspaceCleanupRulesPreview } from './use-workspace-cleanup-host-activity'
import {
  EMPTY_SETUP_PREVIEW_ROWS,
  useWorkspaceCleanupSetupPreviews
} from './use-workspace-cleanup-setup-previews'
import { newRemovals } from './workspace-cleanup-preview-matches'
import { WorkspaceCleanupProtectionSection } from './workspace-cleanup-protection-section'
import {
  setWorkspaceCleanupRuleEnabled,
  type WorkspaceCleanupRuleKey
} from './workspace-cleanup-rule-keys'
import { WorkspaceCleanupRuleRows } from './workspace-cleanup-rule-rows'
import { getWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'
import { workspaceCleanupRowKey } from './workspace-cleanup-workspace-line'

const localOwner = { kind: 'local' } as const
const framelessGroupClass = '-mx-1 rounded-none border-0 bg-transparent px-1 shadow-none'
type Draft = {
  enabled: Partial<Record<WorkspaceCleanupRuleKey, boolean>>
  inactive?: WorkspaceCleanupRules['inactive']
  keepWhen?: WorkspaceCleanupRules['keepWhen']
}

function applyDraft(current: WorkspaceCleanupRules, draft: Draft): WorkspaceCleanupRules {
  const next = GENERAL_WORKSPACE_CLEANUP_RULE_KEYS.reduce(
    (rules, key) =>
      draft.enabled[key] !== undefined && draft.enabled[key] !== rules[key].enabled
        ? setWorkspaceCleanupRuleEnabled(rules, key, draft.enabled[key])
        : rules,
    current
  )
  return {
    ...next,
    inactive:
      next.inactive.enabled && draft.inactive
        ? { ...draft.inactive, enabled: true }
        : next.inactive,
    keepWhen: draft.keepWhen ?? next.keepWhen
  }
}

function mayDeleteMore(current: WorkspaceCleanupRules, next: WorkspaceCleanupRules): boolean {
  return (
    GENERAL_WORKSPACE_CLEANUP_RULE_KEYS.some((key) => !current[key].enabled && next[key].enabled) ||
    (next.inactive.enabled &&
      (next.inactive.afterDays < current.inactive.afterDays ||
        next.inactive.action !== current.inactive.action)) ||
    (current.keepWhen === 'any-local-files' && next.keepWhen === 'uncommitted')
  )
}

export default function WorkspaceCleanupSetupDialog(): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const savedRules = useAppStoreKey('settings', (settings) => settings?.workspaceCleanupPolicy)
  const current = useMemo(() => normalizeWorkspaceCleanupRules(savedRules), [savedRules])
  const [draft, setDraft] = useState<Draft>({ enabled: {} })
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set())
  const [applying, setApplying] = useState(false)
  const next = useMemo(() => applyDraft(current, draft), [current, draft])
  const dirty = JSON.stringify(current) !== JSON.stringify(next)
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(() => dirty)
  const checkingRequired = mayDeleteMore(current, next)
  const previewRules = useWorkspaceCleanupRulesPreview(localOwner)
  const preview = useWorkspaceCleanupSetupPreviews({
    current,
    next,
    checkingRequired,
    previewRules
  })
  const rows = preview.stagedRows ?? EMPTY_SETUP_PREVIEW_ROWS
  const { eligibleKeys, heldFolders, willDelete, deleteBytes } = useMemo(() => {
    const eligibleKeys = new Set(rows.map(workspaceCleanupRowKey))
    const heldFolders = new Set(
      rows.flatMap((r) => (r.folderKey && kept.has(workspaceCleanupRowKey(r)) ? [r.folderKey] : []))
    )
    const willDelete = rows.filter(
      (r) => !kept.has(workspaceCleanupRowKey(r)) && !(r.folderKey && heldFolders.has(r.folderKey))
    )
    return {
      eligibleKeys,
      heldFolders,
      willDelete,
      deleteBytes: willDelete.reduce((sum, r) => sum + (r.sizeBytes ?? 0), 0)
    }
  }, [kept, rows])
  const toggleKeep = (row: WorkspaceCleanupPreviewRow): void =>
    setKept((prev) => {
      const nextSet = new Set(prev)
      if (!nextSet.delete(workspaceCleanupRowKey(row))) {
        nextSet.add(workspaceCleanupRowKey(row))
      }
      return nextSet
    })

  const apply = (): void => {
    if (!applying && dirty) {
      setApplying(true)
      void runApply().finally(() => mountedRef.current && setApplying(false))
    }
  }

  const runApply = async (): Promise<void> => {
    const latest = normalizeWorkspaceCleanupRules(
      useAppStore.getState().settings?.workspaceCleanupPolicy
    )
    const proposed = applyDraft(latest, draft)
    let confirmed: WorkspaceCleanupPreviewRow[] = []
    if (mayDeleteMore(latest, proposed)) {
      let pair: [WorkspaceCleanupPreview, WorkspaceCleanupPreview]
      try {
        pair = await Promise.all([previewRules(proposed), previewRules(latest)])
      } catch (error) {
        toast.error(
          t(
            'components.settings.workspaceCleanup.previewFailed',
            "Couldn't check which workspaces this change matches."
          ),
          { description: errorMessage(error) }
        )
        return
      }
      if (!mountedRef.current) {
        return
      }
      const [freshProposed, freshBaseline] = pair
      const freshRows = newRemovals(freshProposed, freshBaseline)
      const reviewed = new Map(rows.map((r) => [workspaceCleanupRowKey(r), r.folderKey ?? null]))
      const keptFolders = new Set(
        freshRows
          .filter((r) => kept.has(workspaceCleanupRowKey(r)))
          .map((r) => r.folderKey)
          .filter(Boolean)
      )
      if (
        freshRows.some(
          (r) =>
            reviewed.get(workspaceCleanupRowKey(r)) !== (r.folderKey ?? null) ||
            (r.folderKey !== undefined &&
              heldFolders.has(r.folderKey) &&
              !keptFolders.has(r.folderKey))
        )
      ) {
        preview.setStagedResult(proposed, freshProposed, freshRows)
        toast.info(
          t(
            'workspaceCleanup.setup.matchesChanged',
            'Matching workspaces changed. Review the updated list and apply again.'
          )
        )
        return
      }
      for (const row of rows.filter((r) => kept.has(workspaceCleanupRowKey(r)))) {
        const result = await useAppStore
          .getState()
          .updateWorktreeMeta(
            row.worktreeId,
            { isPinned: true },
            { executionHostId: row.executionHostId ?? LOCAL_EXECUTION_HOST_ID }
          )
        if (!result.ok) {
          toast.error(
            t('components.settings.workspaceCleanup.pinFailed', "Couldn't keep {{name}}.", {
              name: row.displayName
            }),
            { description: result.error }
          )
          return
        }
      }
      confirmed = freshRows.filter(
        (row) =>
          !kept.has(workspaceCleanupRowKey(row)) &&
          !(row.folderKey && keptFolders.has(row.folderKey))
      )
    }
    if (!mountedRef.current) {
      return
    }
    const rule = GENERAL_WORKSPACE_CLEANUP_RULE_KEYS.find(
      (key) =>
        proposed[key].enabled && JSON.stringify(proposed[key]) !== JSON.stringify(latest[key])
    )
    void applyWorkspaceCleanupRules({
      rules: proposed,
      expectedRules: latest,
      worktreeIds: confirmed.map((row) => row.worktreeId),
      expectedBranches: Object.fromEntries(confirmed.map((row) => [row.worktreeId, row.branch])),
      target: rule ?? 'keepIgnoredFiles',
      showEmpty: hasEnabledGeneralWorkspaceCleanupRule(proposed) && mayDeleteMore(latest, proposed)
    })
    useAppStore.getState().closeModal()
  }

  const openSettings = (): void => {
    if (!applying) {
      const store = useAppStore.getState()
      store.closeModal()
      store.openSettingsTarget({
        pane: 'workspace-cleanup',
        repoId: null,
        hostScope: localOwner,
        sectionId: getSettingsTitleTargetId(getWorkspaceCleanupSettingsSearchParts().merged.title),
        focusFirstControl: true
      })
      store.openSettingsPage()
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !applying && useAppStore.getState().closeModal()}>
      <DialogContent
        size="flush"
        surface="opaque-panel"
        className="flex max-h-[calc(100dvh-3rem)] flex-col overflow-hidden"
        busy={applying}
        showCloseButton={!applying}
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
        onEscapeKeyDown={(event) => {
          if (dirty) {
            event.preventDefault()
          }
        }}
      >
        <DialogHeader className="mx-5 mt-5 mb-2 shrink-0 text-left">
          <DialogTitle>
            {t('workspaceCleanup.setup.title', 'Automatic workspace cleanup')}
          </DialogTitle>
          <DialogDescription>
            <Trans
              i18n={i18n}
              i18nKey="workspaceCleanup.setup.settingsHint"
              defaults="You can change these anytime in <settingsLink>Settings > Workspace Cleanup</settingsLink>."
              components={{
                settingsLink: (
                  <button
                    type="button"
                    disabled={applying}
                    onClick={openSettings}
                    className="font-medium underline underline-offset-4 hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
                  />
                )
              }}
            />
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 space-y-4 overflow-y-auto px-5 pb-4 scrollbar-sleek">
          <SettingsGroup bodyClassName={framelessGroupClass}>
            <WorkspaceCleanupRuleRows
              rules={next}
              botRule="hidden"
              preloadedMatches={{
                loading: preview.allLoading,
                failed: preview.allFailed,
                onRetry: preview.retryAll,
                byRule: preview.byRule,
                pinKeepForRule: (key) => ({
                  show: next[key].enabled && checkingRequired,
                  eligibleKeys,
                  kept,
                  heldFolders,
                  disabled: applying,
                  onToggle: toggleKeep
                })
              }}
              flushAdvanced
              forceVisible
              revealAdvancedForSearch={false}
              disabled={applying}
              onToggle={(key) =>
                setDraft((previous) => ({
                  ...previous,
                  enabled: { ...previous.enabled, [key]: !next[key].enabled }
                }))
              }
              onChange={(change) =>
                setDraft((previous) => ({ ...previous, inactive: change(next).inactive }))
              }
            />
          </SettingsGroup>
          <WorkspaceCleanupProtectionSection
            keepIgnoredFiles={next.keepWhen === 'any-local-files'}
            forceVisible
            bodyClassName={framelessGroupClass}
            disabled={applying}
            onToggleKeepIgnoredFiles={() =>
              setDraft((prev) => ({
                ...prev,
                keepWhen: next.keepWhen === 'any-local-files' ? 'uncommitted' : 'any-local-files'
              }))
            }
          />
        </div>
        <DialogFooter variant="bar" className="shrink-0 items-center">
          {dirty ? (
            <p role="status" className="mr-auto text-xs tabular-nums text-muted-foreground">
              {preview.checkingFooter ? (
                t(
                  'components.settings.workspaceCleanup.rules.checking',
                  'Checking which workspaces match…'
                )
              ) : preview.stagedRows === null ? (
                <>
                  {t(
                    'components.settings.workspaceCleanup.rules.checkFailed',
                    "Couldn't check which workspaces match."
                  )}{' '}
                  <button
                    type="button"
                    onClick={preview.retryStaged}
                    className="font-medium underline underline-offset-4 hover:text-foreground"
                  >
                    {t('components.settings.workspaceCleanup.retry', 'Try again')}
                  </button>
                </>
              ) : willDelete.length > 0 ? (
                t(
                  'components.settings.workspaceCleanup.enable.summary',
                  '{{count}} will be deleted',
                  {
                    count: willDelete.length
                  }
                )
              ) : (
                t('workspaceCleanup.setup.nothingDeleted', 'Nothing will be deleted now')
              )}
              {!preview.checkingFooter &&
              preview.stagedRows !== null &&
              willDelete.length > 0 &&
              deleteBytes > 0
                ? ` · ${formatBytes(deleteBytes)}`
                : null}
            </p>
          ) : null}
          <DialogClose asChild>
            <Button variant="ghost" disabled={applying}>
              {t('components.settings.workspaceCleanup.enable.cancel', 'Cancel')}
            </Button>
          </DialogClose>
          <Button
            onClick={apply}
            disabled={!dirty || preview.checkingFooter || preview.stagedRows === null || applying}
          >
            {t('components.settings.workspaceCleanup.change.apply', 'Apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
