import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  runtimeTargetEnvironmentId,
  runtimeTargetForOwnerEnvironment
} from '@/runtime/rpc/targets/runtime-client-target'
import { onWorkspaceCleanupRunFinished } from '@/runtime/workspace-cleanup/workspace-cleanup-run-finished-window-event'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { errorMessage } from '#shared/errors/error-message'
import {
  hasEnabledWorkspaceCleanupRule,
  type WorkspaceCleanupRules
} from '#shared/workspace-cleanup/workspace-cleanup-policy'
import { serializeWorkspaceCleanupRulesForHost } from './use-workspace-cleanup-host-rules'
import type {
  WorkspaceCleanupPreview,
  WorkspaceCleanupReport
} from '#shared/workspace-cleanup/workspace-cleanup-run'

// The host reads Git state for every workspace before it answers; matches the CLI's wait.
const EVALUATE_TIMEOUT_MS = 10 * 60 * 1000
const REPORT_TIMEOUT_MS = 30_000

export function useWorkspaceCleanupRulesPreview(
  owner: RuntimeClientTarget,
  supportsBotWorkspaces = true
): (rules: WorkspaceCleanupRules) => Promise<WorkspaceCleanupPreview> {
  return useCallback(
    (rules: WorkspaceCleanupRules) =>
      callRuntimeRpc(
        owner,
        'workspaceCleanup.preview',
        {
          rules: serializeWorkspaceCleanupRulesForHost(rules, supportsBotWorkspaces, false)
        },
        { timeoutMs: EVALUATE_TIMEOUT_MS }
      ),
    [owner, supportsBotWorkspaces]
  )
}

export type WorkspaceCleanupMatchesCheck = {
  state: 'loading' | 'error'
  onRetry: () => void
}

export type WorkspaceCleanupHostReport =
  | { state: 'loading' }
  | { state: 'unsupported' }
  | { state: 'error'; message: string }
  /** `readAt` is when the report was read; relative times are shown as of then. */
  | { state: 'ready'; report: WorkspaceCleanupReport; readAt: number }

/** What the selected host's runner did and would do now; refreshed when it finishes a run. */
export function useWorkspaceCleanupHostActivity(
  owner: RuntimeClientTarget,
  rules: WorkspaceCleanupRules | null,
  supportsBotWorkspaces = true,
  supportsHiddenExternalWorktrees = false
): {
  hostReport: WorkspaceCleanupHostReport
  /** What the host's current rules match now; null until read or while no rule is on. */
  preview: WorkspaceCleanupPreview | null
  matchesCheck?: WorkspaceCleanupMatchesCheck
  cleaningUp: boolean
  cleanUpNow: () => Promise<void>
  previewRules: (rules: WorkspaceCleanupRules) => Promise<WorkspaceCleanupPreview>
  /** Makes a preview of rules that were just saved the page's matches, instead of scanning them again. */
  adoptPreview: (rules: WorkspaceCleanupRules, preview: WorkspaceCleanupPreview) => void
} {
  const t = useTranslate()
  const environmentId = runtimeTargetEnvironmentId(owner)
  const ownerKey = environmentId ?? 'local'
  const rulesKey = rules ? JSON.stringify(rules) : null
  const anyRuleOn = rules ? hasEnabledWorkspaceCleanupRule(rules) : false
  const [reportState, setReportState] = useState<{
    ownerKey: string
    hostReport: WorkspaceCleanupHostReport
    retry?: () => void
  } | null>(null)
  // Keyed by the rules it evaluated, so a rule change never shows the old rules' matches.
  const [previewState, setPreviewState] = useState<{
    ownerKey: string
    rulesKey: string
    revision: number
    preview: WorkspaceCleanupPreview | 'loading' | 'error'
  } | null>(null)
  const [cleaningUp, setCleaningUp] = useState(false)
  const [revision, setRevision] = useState(0)
  const [reportAttempt, setReportAttempt] = useState(0)

  useEffect(
    () =>
      onWorkspaceCleanupRunFinished((detail) => {
        if ((detail.environmentId ?? 'local') === ownerKey) {
          setRevision((value) => value + 1)
        }
      }),
    [ownerKey]
  )

  useEffect(() => {
    // Read once the rules are in: their arrival would otherwise read the report a second time.
    if (!rulesKey) {
      return
    }
    let current = true
    const target = runtimeTargetForOwnerEnvironment(environmentId)
    void callRuntimeRpc(target, 'workspaceCleanup.report', undefined, {
      timeoutMs: REPORT_TIMEOUT_MS
    }).then(
      (report) => {
        if (current) {
          setReportState({ ownerKey, hostReport: { state: 'ready', report, readAt: Date.now() } })
        }
      },
      (error: unknown) => {
        if (current) {
          setReportState({
            ownerKey,
            retry: () => {
              if (current) {
                setReportState(null)
                setReportAttempt((value) => value + 1)
              }
            },
            hostReport: isMethodMissing(error, HOSTS_BEFORE.v1_4_259)
              ? { state: 'unsupported' }
              : { state: 'error', message: errorMessage(error) }
          })
        }
      }
    )
    return () => {
      current = false
    }
    // A rule change reschedules the next run, so the report is read again with the rules.
  }, [environmentId, ownerKey, rulesKey, revision, reportAttempt])

  const scopedPreview =
    anyRuleOn && previewState?.ownerKey === ownerKey && previewState.rulesKey === rulesKey
      ? previewState
      : null
  const previewIsCurrent =
    scopedPreview?.revision === revision && scopedPreview.preview !== 'loading'
  useEffect(() => {
    // A rule change already previewed its rules before saving them.
    if (!anyRuleOn || !rulesKey || previewIsCurrent) {
      return
    }
    let current = true
    const target = runtimeTargetForOwnerEnvironment(environmentId)
    void callRuntimeRpc(
      target,
      'workspaceCleanup.preview',
      {},
      {
        timeoutMs: EVALUATE_TIMEOUT_MS
      }
    ).then(
      (preview) => {
        if (current) {
          setPreviewState({ ownerKey, rulesKey, revision, preview })
        }
      },
      () => {
        if (current) {
          setPreviewState({ ownerKey, rulesKey, revision, preview: 'error' })
        }
      }
    )
    return () => {
      current = false
    }
  }, [anyRuleOn, environmentId, ownerKey, rulesKey, revision, previewIsCurrent])

  const cleanUpNow = useCallback(async () => {
    setCleaningUp(true)
    try {
      await callRuntimeRpc(
        owner,
        'workspaceCleanup.runNow',
        { trigger: 'run-now' },
        {
          timeoutMs: EVALUATE_TIMEOUT_MS
        }
      )
    } catch (error) {
      toast.error(t('components.settings.workspaceCleanup.runFailed', "Couldn't run cleanup."), {
        description: errorMessage(error)
      })
    }
    // The host's finished-run event refreshes the report and the matches.
    setCleaningUp(false)
  }, [owner, t])

  const previewRules = useCallback(
    (nextRules: WorkspaceCleanupRules): Promise<WorkspaceCleanupPreview> =>
      callRuntimeRpc<WorkspaceCleanupPreview>(
        owner,
        'workspaceCleanup.preview',
        {
          rules: serializeWorkspaceCleanupRulesForHost(
            nextRules,
            supportsBotWorkspaces,
            supportsHiddenExternalWorktrees
          )
        },
        { timeoutMs: EVALUATE_TIMEOUT_MS }
      ),
    [owner, supportsBotWorkspaces, supportsHiddenExternalWorktrees]
  )

  return {
    hostReport: reportState?.ownerKey === ownerKey ? reportState.hostReport : { state: 'loading' },
    preview: typeof scopedPreview?.preview === 'object' ? scopedPreview.preview : null,
    matchesCheck:
      scopedPreview?.revision === revision && typeof scopedPreview.preview === 'string'
        ? {
            state: scopedPreview.preview,
            onRetry: () => {
              setPreviewState({ ...scopedPreview, preview: 'loading' })
              if (reportState?.hostReport.state === 'error') {
                reportState.retry?.()
              }
            }
          }
        : undefined,
    cleaningUp,
    cleanUpNow,
    previewRules,
    adoptPreview: (savedRules, preview) =>
      setPreviewState({ ownerKey, rulesKey: JSON.stringify(savedRules), revision, preview })
  }
}
