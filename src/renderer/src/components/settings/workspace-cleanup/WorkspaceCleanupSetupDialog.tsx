import { useCallback, useMemo, useState } from 'react'
import { Trans } from 'react-i18next'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { useMountedRef } from '@/hooks/useMountedRef'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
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
  normalizeWorkspaceCleanupRules,
  type WorkspaceCleanupRules
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type {
  WorkspaceCleanupPreview,
  WorkspaceCleanupPreviewRow
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { getSettingsTitleTargetId } from '../section-layout/settings-target-highlight'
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
type Draft = {
  enabled: Partial<Record<WorkspaceCleanupRuleKey, boolean>>
  inactive?: WorkspaceCleanupRules['inactive']
  keepWhen?: WorkspaceCleanupRules['keepWhen']
}

function applyDraft(current: WorkspaceCleanupRules, draft: Draft): WorkspaceCleanupRules {
  const next = GENERAL_WORKSPACE_CLEANUP_RULE_KEYS.reduce((rules, key) => {
    const enabled = draft.enabled[key]
    return enabled !== undefined && enabled !== rules[key].enabled
      ? setWorkspaceCleanupRuleEnabled(rules, key, enabled)
      : rules
  }, current)
  const inactive =
    next.inactive.enabled && draft.inactive ? { ...draft.inactive, enabled: true } : next.inactive
  return { ...next, inactive, keepWhen: draft.keepWhen ?? next.keepWhen }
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
  const savedRules = useAppStore((state) => state.settings?.workspaceCleanupPolicy)
  const updateWorktreeMeta = useAppStore((state) => state.updateWorktreeMeta)
  const current = useMemo(() => normalizeWorkspaceCleanupRules(savedRules), [savedRules])
  const [draft, setDraft] = useState<Draft>({ enabled: {} })
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set())
  const [applying, setApplying] = useState(false)
  const next = useMemo(() => applyDraft(current, draft), [current, draft])
  const dirty = JSON.stringify(current) !== JSON.stringify(next)
  const checkingRequired = mayDeleteMore(current, next)
  const previewRules = useWorkspaceCleanupRulesPreview(localOwner)
  const {
    allLoading,
    allFailed,
    byRule,
    stagedRows,
    checkingFooter,
    retryAll,
    retryStaged,
    setStagedResult
  } = useWorkspaceCleanupSetupPreviews({ current, next, checkingRequired, previewRules })

  const eligibleKeys = useMemo(
    () => new Set((stagedRows ?? EMPTY_SETUP_PREVIEW_ROWS).map(workspaceCleanupRowKey)),
    [stagedRows]
  )

  const heldFolders = useMemo(() => {
    const rows = stagedRows ?? EMPTY_SETUP_PREVIEW_ROWS
    return new Set(
      rows.flatMap((r) => (r.folderKey && kept.has(workspaceCleanupRowKey(r)) ? [r.folderKey] : []))
    )
  }, [kept, stagedRows])

  const willDelete = useMemo(
    () =>
      (stagedRows ?? EMPTY_SETUP_PREVIEW_ROWS).filter(
        (r) =>
          !kept.has(workspaceCleanupRowKey(r)) && !(r.folderKey && heldFolders.has(r.folderKey))
      ),
    [heldFolders, kept, stagedRows]
  )
  const deleteBytes = willDelete.reduce((sum, row) => sum + (row.sizeBytes ?? 0), 0)

  const toggleKeep = useCallback((row: WorkspaceCleanupPreviewRow): void => {
    const key = workspaceCleanupRowKey(row)
    setKept((prev) => {
      const nextSet = new Set(prev)
      if (!nextSet.delete(key)) {
        nextSet.add(key)
      }
      return nextSet
    })
  }, [])

  const apply = (): void => {
    if (applying || !dirty) {
      return
    }
    setApplying(true)
    void runApply().finally(() => {
      if (mountedRef.current) {
        setApplying(false)
      }
    })
  }

  const runApply = async (): Promise<void> => {
    const latest = normalizeWorkspaceCleanupRules(
      useAppStore.getState().settings?.workspaceCleanupPolicy
    )
    const proposed = applyDraft(latest, draft)
    if (mayDeleteMore(latest, proposed)) {
      let freshProposed: WorkspaceCleanupPreview
      let freshBaseline: WorkspaceCleanupPreview
      try {
        ;[freshProposed, freshBaseline] = await Promise.all([
          previewRules(proposed),
          previewRules(latest)
        ])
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
      const freshRows = newRemovals(freshProposed, freshBaseline)
      const reviewedRows = stagedRows ?? EMPTY_SETUP_PREVIEW_ROWS
      const reviewed = new Map(
        reviewedRows.map((r) => [workspaceCleanupRowKey(r), r.folderKey ?? null])
      )
      const freshKept = freshRows.filter((r) => kept.has(workspaceCleanupRowKey(r)))
      const keptFolders = new Set(freshKept.map((r) => r.folderKey).filter(Boolean))
      if (
        freshRows.some(
          (r) =>
            reviewed.get(workspaceCleanupRowKey(r)) !== (r.folderKey ?? null) ||
            (r.folderKey !== undefined &&
              heldFolders.has(r.folderKey) &&
              !keptFolders.has(r.folderKey))
        )
      ) {
        setStagedResult(proposed, freshProposed, freshRows)
        toast.info(
          t(
            'workspaceCleanup.setup.matchesChanged',
            'Matching workspaces changed. Review the updated list and apply again.'
          )
        )
        return
      }
      for (const row of reviewedRows.filter((r) => kept.has(workspaceCleanupRowKey(r)))) {
        const result = await updateWorktreeMeta(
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
    }
    if (!mountedRef.current) {
      return
    }
    try {
      await useAppStore.getState().updateSettingsOrThrow({ workspaceCleanupPolicy: proposed })
      if (mountedRef.current) {
        useAppStore.getState().closeModal()
      }
    } catch (error) {
      toast.error(
        t('components.settings.workspaceCleanup.updateFailed', "Couldn't save the cleanup rules."),
        { description: errorMessage(error) }
      )
    }
  }

  const openSettings = (): void => {
    if (applying) {
      return
    }
    const { closeModal, openSettingsTarget, openSettingsPage } = useAppStore.getState()
    closeModal()
    openSettingsTarget({
      pane: 'workspace-cleanup',
      repoId: null,
      hostScope: { kind: 'local' },
      sectionId: getSettingsTitleTargetId(getWorkspaceCleanupSettingsSearchParts().merged.title),
      focusFirstControl: true
    })
    openSettingsPage()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !applying && useAppStore.getState().closeModal()}>
      <DialogContent
        size="flush"
        surface="opaque-panel"
        className="flex max-h-[calc(100dvh-3rem)] flex-col overflow-hidden"
        busy={applying}
        showCloseButton={!applying}
      >
        <DialogHeader className="mx-5 mt-5 mb-2 shrink-0 gap-1 text-left">
          <DialogTitle>
            {t('components.settings.workspaceCleanup.automatic.title', 'Automatic cleanup')}
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            <Trans
              i18n={i18n}
              i18nKey="workspaceCleanup.setup.settingsHint"
              defaults="You can change these anytime in <settingsLink>Settings</settingsLink>."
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
          <SettingsGroup bodyClassName="-mx-1 rounded-none border-0 bg-transparent px-1 shadow-none">
            <WorkspaceCleanupRuleRows
              rules={next}
              botRule="hidden"
              preloadedMatches={{
                loading: allLoading,
                failed: allFailed,
                onRetry: retryAll,
                byRule,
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
              {checkingFooter ? (
                t(
                  'components.settings.workspaceCleanup.rules.checking',
                  'Checking which workspaces match…'
                )
              ) : stagedRows === null ? (
                <>
                  {t(
                    'components.settings.workspaceCleanup.rules.checkFailed',
                    "Couldn't check which workspaces match."
                  )}{' '}
                  <button
                    type="button"
                    onClick={retryStaged}
                    className="font-medium underline underline-offset-4 hover:text-foreground"
                  >
                    {t('components.settings.workspaceCleanup.retry', 'Try again')}
                  </button>
                </>
              ) : willDelete.length > 0 ? (
                t(
                  'components.settings.workspaceCleanup.enable.summary',
                  '{{count}} will be deleted',
                  { count: willDelete.length }
                )
              ) : (
                t('workspaceCleanup.setup.nothingDeleted', 'Nothing will be deleted now')
              )}
              {!checkingFooter && stagedRows !== null && willDelete.length > 0 && deleteBytes > 0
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
            disabled={!dirty || checkingFooter || stagedRows === null || applying}
          >
            {t('components.settings.workspaceCleanup.change.apply', 'Apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
