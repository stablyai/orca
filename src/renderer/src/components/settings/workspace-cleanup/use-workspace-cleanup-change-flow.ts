import { useRef, useState } from 'react'
import { toast } from 'sonner'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../shared/errors/error-message'
import type {
  WorkspaceCleanupPreview as Preview,
  WorkspaceCleanupPreviewRow as PreviewRow
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { useTranslate } from '@/i18n/use-translate'
import { useMountedRef } from '@/hooks/useMountedRef'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { newRemovals } from './workspace-cleanup-preview-matches'
import type { WorkspaceCleanupRulePhase as RulePhase } from './workspace-cleanup-rule-rows'
import type { WorkspaceCleanupRuleKey as RuleKey } from './workspace-cleanup-rule-keys'
import type { WorkspaceCleanupRuleChangeRequest as ChangeRequest } from './workspace-cleanup-rule-change-dialog'
import { workspaceCleanupRowKey } from './workspace-cleanup-workspace-line'
import {
  useWorkspaceCleanupRuleFocus,
  type WorkspaceCleanupChangeOutcome
} from './use-workspace-cleanup-rule-focus'
import { isRepoOverrideUnsupportedError } from './use-workspace-cleanup-rule-previews'
import { appStoreActions } from '@/store/actions'

type ChangeSpec<B, N> = {
  buildNext: (baseline: B) => N | undefined
  request: (baseline: B, next: N) => Omit<ChangeRequest, 'rows'> | null
  pendingKey?: RuleKey | null
  initialPhase?: RulePhase
  returnFocusEl?: HTMLElement | null
}
type CheckResult =
  | { kind: 'checked'; rows: PreviewRow[]; nextPreview?: Preview }
  | { kind: 'failed'; retryable: boolean }

/** Shared preview -> confirm -> pin -> save flow for both Global and Project cleanup rules. */
export function useWorkspaceCleanupChangeFlow<B, N>(args: {
  owner: RuntimeClientTarget
  readBaseline: () => Promise<B | null>
  shouldPreview: (baseline: B, next: N) => boolean
  previewPair: (baseline: B, next: N) => Promise<[Preview, Preview] | null>
  onPreviewUnsupported?: () => void
  toastOnSaveFalse?: boolean
  save: (next: N, nextPreview?: Preview) => Promise<boolean>
}) {
  const t = useTranslate()
  const updateWorktreeMeta = appStoreActions.updateWorktreeMeta
  type Spec = ChangeSpec<B, N>
  const [pending, setPending] = useState<{ key: RuleKey; phase: RulePhase } | null>(null)
  const [failedCheck, setFailedCheck] = useState<{ key: RuleKey; spec: Spec } | null>(null)
  const [pendingChange, setPendingChange] = useState<(ChangeRequest & { spec: Spec }) | null>(null)
  const [returnTargetKey, setReturnTargetKey] = useState<RuleKey | null>(null)
  const [busy, setBusy] = useState(false)
  const [unsavedChanges, setUnsavedChanges] = useState(0)
  const busyRef = useRef(false)
  const returnFocusElRef = useRef<HTMLElement | null>(null)
  const mountedRef = useMountedRef()
  const { registerSwitch, focusRule, settleFocus } = useWorkspaceCleanupRuleFocus(mountedRef)

  const finish = (saved: boolean): void => {
    busyRef.current = false
    setBusy(false)
    setPending(null)
    setPendingChange(null)
    if (!saved) {
      setUnsavedChanges((n) => n + 1)
    }
  }

  const persist = async (next: N, nextPreview?: Preview): Promise<boolean> => {
    const fail = t(
      'components.settings.workspaceCleanup.updateFailed',
      "Couldn't save the cleanup rules."
    )
    try {
      const saved = await args.save(next, nextPreview)
      if (!saved && args.toastOnSaveFalse) {
        toast.error(fail)
      }
      return saved
    } catch (error) {
      toast.error(fail, { description: errorMessage(error) })
      return false
    }
  }

  const checkRemovals = async (baseline: B, next: N, toastFail: boolean): Promise<CheckResult> => {
    if (!args.shouldPreview(baseline, next)) {
      return { kind: 'checked', rows: [] }
    }
    const fail = t(
      'components.settings.workspaceCleanup.previewFailed',
      "Couldn't check which workspaces this change matches."
    )
    try {
      const pair = await args.previewPair(baseline, next)
      if (pair) {
        return { kind: 'checked', rows: newRemovals(pair[0], pair[1]), nextPreview: pair[0] }
      }
      toast.error(fail)
      return { kind: 'failed', retryable: false }
    } catch (error) {
      const unsupported = Boolean(
        args.onPreviewUnsupported && isRepoOverrideUnsupportedError(error)
      )
      if (unsupported) {
        args.onPreviewUnsupported?.()
      }
      if (unsupported || toastFail) {
        toast.error(fail, { description: errorMessage(error) })
      }
      return { kind: 'failed', retryable: !unsupported }
    }
  }

  const applyChange = async (spec: Spec): Promise<WorkspaceCleanupChangeOutcome> => {
    if (busyRef.current) {
      return 'busy'
    }
    busyRef.current = true
    returnFocusElRef.current =
      spec.returnFocusEl ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    setBusy(true)
    setFailedCheck(null)
    const pendingKey = spec.pendingKey ?? null
    setPending(pendingKey ? { key: pendingKey, phase: spec.initialPhase ?? 'saving' } : null)
    const baseline = await args.readBaseline()
    if (!mountedRef.current) {
      return 'unmounted'
    }
    const next = baseline ? spec.buildNext(baseline) : undefined
    if (!baseline || next === undefined) {
      finish(false)
      return 'host-unavailable'
    }
    const request = spec.request(baseline, next)
    const enabling = request?.kind === 'enable' && pendingKey !== null
    const outcome: CheckResult = request
      ? await checkRemovals(baseline, next, !enabling)
      : { kind: 'checked', rows: [] }
    if (!mountedRef.current) {
      return 'unmounted'
    }
    if (outcome.kind === 'failed') {
      if (enabling && outcome.retryable) {
        setFailedCheck({ key: pendingKey, spec })
      }
      finish(false)
      return 'check-failed'
    }
    if (request && (outcome.rows.length > 0 || request.kind === 'disable-ignored-files')) {
      setPending(null)
      setReturnTargetKey(pendingKey)
      setPendingChange({ ...request, rows: outcome.rows, spec })
      return 'confirming'
    }
    if (enabling) {
      setPending({ key: pendingKey, phase: 'enabling' })
    }
    const saved = await persist(next, outcome.nextPreview)
    if (!mountedRef.current) {
      return 'unmounted'
    }
    finish(saved)
    return saved ? 'saved' : 'save-failed'
  }

  const confirmChange = async (keep: PreviewRow[]): Promise<void> => {
    const change = pendingChange
    const baseline = change ? await args.readBaseline() : null
    if (!change || !baseline || !mountedRef.current) {
      return
    }
    const next = change.spec.buildNext(baseline)
    if (next === undefined) {
      finish(false)
      return
    }
    const outcome = await checkRemovals(baseline, next, true)
    if (outcome.kind === 'failed' || !mountedRef.current) {
      return
    }
    const listed = new Map(change.rows.map((r) => [workspaceCleanupRowKey(r), r.folderKey ?? null]))
    if (outcome.rows.some((r) => listed.get(workspaceCleanupRowKey(r)) !== (r.folderKey ?? null))) {
      setPendingChange({ ...change, rows: outcome.rows })
      return
    }
    const hostId = args.owner.kind === 'environment' ? getRuntimeTargetHostId(args.owner) : null
    for (const row of keep) {
      const result = await updateWorktreeMeta(
        row.worktreeId,
        { isPinned: true },
        { executionHostId: hostId ?? row.executionHostId ?? LOCAL_EXECUTION_HOST_ID }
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
    if (mountedRef.current && (await persist(next, outcome.nextPreview))) {
      finish(true)
    }
  }

  return {
    busy,
    unsavedChanges,
    operation: {
      pending,
      failedKey: failedCheck?.key ?? null,
      returnTargetKey,
      busy,
      onRetry: () => {
        if (failedCheck && !busyRef.current) {
          focusRule(failedCheck.key)
          void applyChange(failedCheck.spec).then((o) => settleFocus(failedCheck.key, o))
        }
      },
      switchRef: registerSwitch
    },
    applyChange,
    dialogProps: {
      request: pendingChange,
      onCancel: () => finish(false),
      onConfirm: confirmChange,
      onCloseAutoFocus: (event: Event) => {
        if (!event.defaultPrevented) {
          const el = returnFocusElRef.current
          if (returnTargetKey !== null && focusRule(returnTargetKey)) {
            event.preventDefault()
          } else if (el && el !== document.body && el.isConnected) {
            event.preventDefault()
            el.focus()
          }
        }
        if (pendingChange === null) {
          setReturnTargetKey(null)
          returnFocusElRef.current = null
        }
      }
    },
    settleFocus
  }
}
