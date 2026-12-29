import { toast } from 'sonner'
import { TRAILING_ACTIONS_CLASS_NAMES } from '@/components/ui/sonner'
import { translate as t } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import { formatBytes } from '../../../../../shared/text/format-bytes'
import type { WorkspaceCleanupRules } from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import {
  WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS,
  type WorkspaceCleanupApplyResult
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { getSettingsTitleTargetId } from '../section-layout/settings-target-highlight'
import { getWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'
import type { WorkspaceCleanupRuleKey } from './workspace-cleanup-rule-keys'

type ResultCopy = {
  title: string
  description: string
  error?: true
}

function deletedTitle(count: number, bytes: number): string {
  return bytes > 0
    ? t(
        'workspaceCleanup.setup.deletedWithSize',
        'Deleted {{count}} workspaces and freed {{size}}',
        {
          count,
          size: formatBytes(bytes),
          defaultValue_one: 'Deleted {{count}} workspace and freed {{size}}'
        }
      )
    : t('workspaceCleanup.setup.deleted', 'Deleted {{count}} workspaces', {
        count,
        defaultValue_one: 'Deleted {{count}} workspace'
      })
}

export function workspaceCleanupApplyResultCopy(
  result: WorkspaceCleanupApplyResult | null,
  showEmpty: boolean,
  scheduledRunsDelete: boolean
): ResultCopy | null {
  if (!result) {
    return {
      title: t('workspaceCleanup.setup.unknownTitle', 'Cleanup may still be running'),
      description: t(
        'workspaceCleanup.setup.unknownDescription',
        'Check Workspace Cleanup in Settings for what was deleted.'
      )
    }
  }
  if (result.status === 'not-saved') {
    return {
      title: t('workspaceCleanup.setup.notSavedTitle', "Couldn't turn on auto-cleanup"),
      description: t(
        'workspaceCleanup.setup.notSavedDescription',
        "Nothing was deleted and your rules weren't changed."
      ),
      error: true
    }
  }
  const { deleted, freedBytes, kept, error } = result
  const continues = scheduledRunsDelete
    ? t(
        'workspaceCleanup.setup.continues',
        'Orca will keep deleting workspaces that match your cleanup rules.'
      )
    : t(
        'workspaceCleanup.setup.continuesListing',
        'Scheduled runs only list matching workspaces until you turn on "{{setting}}".',
        { setting: getWorkspaceCleanupSettingsSearchParts().unattendedDeletion.title }
      )
  if (error && !scheduledRunsDelete) {
    return {
      title: t('workspaceCleanup.setup.failedTitle', "Couldn't finish cleanup"),
      description:
        deleted > 0
          ? t('workspaceCleanup.setup.partialErrorListing', '{{summary}}. {{continues}}', {
              summary: deletedTitle(deleted, freedBytes),
              continues
            })
          : continues,
      error: true
    }
  }
  if (error) {
    return {
      title: t('workspaceCleanup.setup.failedTitle', "Couldn't finish cleanup"),
      description:
        deleted > 0
          ? t(
              'workspaceCleanup.setup.partialError',
              '{{summary}}. Your rules are on, and the next run will try the rest.',
              { summary: deletedTitle(deleted, freedBytes) }
            )
          : t(
              'workspaceCleanup.setup.failedDescription',
              'Your rules are on, and the next run will try again.'
            ),
      error: true
    }
  }
  if (deleted > 0 || kept > 0) {
    return {
      title:
        deleted > 0
          ? deletedTitle(deleted, freedBytes)
          : t('workspaceCleanup.setup.noDeletions', 'No workspaces were deleted'),
      description:
        kept > 0
          ? t(
              'workspaceCleanup.setup.kept',
              "{{count}} weren't deleted because they changed or are in use. {{continues}}",
              {
                count: kept,
                continues,
                defaultValue_one:
                  "{{count}} wasn't deleted because it changed or is in use. {{continues}}"
              }
            )
          : continues
    }
  }
  return showEmpty
    ? {
        title: t('workspaceCleanup.setup.enabledTitle', 'Auto-cleanup is on'),
        description: t(
          'workspaceCleanup.setup.enabledDescription',
          'No workspaces match your rules right now. {{continues}}',
          { continues }
        )
      }
    : null
}

export async function applyWorkspaceCleanupRules({
  rules,
  expectedRules,
  worktreeIds,
  expectedBranches,
  target,
  showEmpty
}: {
  rules: WorkspaceCleanupRules
  expectedRules: WorkspaceCleanupRules
  worktreeIds: string[]
  expectedBranches?: Record<string, string>
  target: WorkspaceCleanupRuleKey | 'keepIgnoredFiles'
  showEmpty: boolean
}): Promise<void> {
  const id = worktreeIds.length
    ? toast.loading(
        t('workspaceCleanup.setup.deleting', 'Deleting {{count}} workspaces…', {
          count: worktreeIds.length,
          defaultValue_one: 'Deleting {{count}} workspace…'
        })
      )
    : undefined
  let closed = false
  const close = (): void => {
    closed = true
  }
  window.addEventListener('pagehide', close, { once: true })
  const result = await withTimeout<WorkspaceCleanupApplyResult | null>(
    callRuntimeRpc({ kind: 'local' }, 'workspaceCleanup.applyRules', {
      rules,
      expectedRules,
      worktreeIds,
      ...(expectedBranches && Object.keys(expectedBranches).length > 0 ? { expectedBranches } : {}),
      timeoutMs: WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS
    }),
    WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS,
    null
  )
  window.removeEventListener('pagehide', close)
  if (closed) {
    return
  }
  const copy = workspaceCleanupApplyResultCopy(
    result,
    showEmpty,
    useAppStore.getState().settings?.workspaceCleanupUnattendedDeletion === true
  )
  if (!copy) {
    if (id !== undefined) {
      toast.dismiss(id)
    }
    return
  }
  const publish = copy.error ? toast.error : result ? toast.success : toast
  publish(copy.title, {
    id,
    description: copy.description,
    classNames: TRAILING_ACTIONS_CLASS_NAMES,
    action:
      result?.status !== 'not-saved'
        ? {
            label: t('workspaceCleanup.setup.changeRules', 'Change rules'),
            onClick: () => {
              const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
              openSettingsTarget({
                pane: 'workspace-cleanup',
                repoId: null,
                hostScope: { kind: 'local' },
                sectionId: getSettingsTitleTargetId(
                  getWorkspaceCleanupSettingsSearchParts()[target].title
                ),
                focusFirstControl: true
              })
              openSettingsPage()
            }
          }
        : undefined
  })
}
