import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { errorMessage } from '../../../../../shared/errors/error-message'
import {
  workspaceCleanupRulesEqual,
  WORKSPACE_CLEANUP_RULES_CHANGED,
  type WorkspaceCleanupRules
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type {
  WorkspaceCleanupPreview,
  WorkspaceCleanupPreviewRow
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-run'
import type { WorkspaceCleanupRuleChangeRequest } from './workspace-cleanup-rule-change-dialog'
import { mergeWorkspaceCleanupRuleDraft } from './workspace-cleanup-rule-draft'

type RulesChange = (rules: WorkspaceCleanupRules) => WorkspaceCleanupRules

type Draft = { ownerKey: string; before: WorkspaceCleanupRules; rules: WorkspaceCleanupRules }
type Operation = { ownerKey: string; phase: 'checking' | 'saving'; revision: number }
type Review = {
  ownerKey: string
  revision: number
  draft: Draft
  preview: WorkspaceCleanupPreview
  rules: WorkspaceCleanupRules
  hostRules: WorkspaceCleanupRules
  request: WorkspaceCleanupRuleChangeRequest
}

function createReview(
  work: Operation,
  draft: Draft,
  previous: WorkspaceCleanupRules,
  rules: WorkspaceCleanupRules,
  preview: WorkspaceCleanupPreview
): Review {
  const discard =
    rules.inactive.discardLocalChanges === true &&
    (previous.inactive.discardLocalChanges !== true ||
      draft.before.inactive.discardLocalChanges !== true)
  const disableIgnored =
    (previous.keepWhen === 'any-local-files' || draft.before.keepWhen === 'any-local-files') &&
    rules.keepWhen !== 'any-local-files'
  return {
    ownerKey: work.ownerKey,
    revision: work.revision,
    draft,
    preview,
    rules,
    hostRules: previous,
    request: {
      kind: discard ? 'discard-local-changes' : disableIgnored ? 'disable-ignored-files' : 'apply',
      ruleTitle: '',
      rows: preview.rows.filter((row) => row.evaluation.action !== 'keep'),
      discardAfterDays: rules.inactive.afterDays,
      disableIgnoredFiles: disableIgnored
    }
  }
}

export function useWorkspaceCleanupRulesDraft(options: {
  ownerKey: string
  rules: WorkspaceCleanupRules | null
  readLatest: () => Promise<WorkspaceCleanupRules | null>
  previewRules: (rules: WorkspaceCleanupRules) => Promise<WorkspaceCleanupPreview>
  save: (
    rules: WorkspaceCleanupRules,
    preview: WorkspaceCleanupPreview | null,
    expected: WorkspaceCleanupRules
  ) => Promise<boolean>
  pinRows: (rows: WorkspaceCleanupPreviewRow[], isCurrent: () => boolean) => Promise<boolean>
}) {
  const t = useTranslate()
  const mounted = useMountedRef()
  const context = useRef(options)
  const owner = useRef(options.ownerKey)
  const revision = useRef(0)
  if (owner.current !== options.ownerKey) {
    owner.current = options.ownerKey
    revision.current += 1
  }
  context.current = options
  const active = useRef<Operation | null>(null)
  const [operation, setOperation] = useState<Operation | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [review, setReview] = useState<Review | null>(null)
  const currentDraft = draft?.ownerKey === options.ownerKey ? draft : null
  const rules = currentDraft?.rules ?? options.rules
  const dirty = rules !== null && JSON.stringify(rules) !== JSON.stringify(options.rules)
  const currentOperation = operation?.ownerKey === options.ownerKey ? operation : null
  const saving = currentOperation?.phase === 'saving'

  const isCurrent = (work: Operation): boolean =>
    mounted.current &&
    active.current === work &&
    owner.current === work.ownerKey &&
    revision.current === work.revision

  const finish = (work: Operation): void => {
    if (active.current === work) {
      active.current = null
      if (mounted.current) {
        setOperation(null)
      }
    }
  }

  const edit = (change: RulesChange): void => {
    if (
      !options.rules ||
      (active.current?.ownerKey === options.ownerKey && active.current.phase === 'saving')
    ) {
      return
    }
    revision.current += 1
    if (active.current?.phase === 'checking') {
      finish(active.current)
    }
    setReview(null)
    const baseline = options.rules
    setDraft((previous) => {
      const current = previous?.ownerKey === options.ownerKey ? previous : null
      return {
        ownerKey: options.ownerKey,
        before: current?.before ?? baseline,
        rules: change(current?.rules ?? baseline)
      }
    })
  }

  const reset = (): void => {
    if (saving) {
      return
    }
    revision.current += 1
    if (active.current?.phase === 'checking') {
      finish(active.current)
    }
    setDraft(null)
    setReview(null)
  }

  const commit = async (
    work: Operation,
    intent: Draft,
    reviewedHostRules: WorkspaceCleanupRules,
    checkedRules: WorkspaceCleanupRules,
    preview: WorkspaceCleanupPreview,
    kept: WorkspaceCleanupPreviewRow[]
  ): Promise<void> => {
    if (!isCurrent(work)) {
      return
    }
    work.phase = 'saving'
    setOperation({ ...work })
    const latest = await context.current.readLatest()
    if (!latest || !isCurrent(work)) {
      return
    }
    const next = mergeWorkspaceCleanupRuleDraft(intent.before, intent.rules, latest)
    if (
      !workspaceCleanupRulesEqual(latest, reviewedHostRules) ||
      !workspaceCleanupRulesEqual(next, checkedRules)
    ) {
      work.phase = 'checking'
      setOperation({ ...work })
      const refreshed = await context.current.previewRules(next)
      if (isCurrent(work)) {
        setReview(createReview(work, intent, latest, next, refreshed))
      }
      return
    }
    if (!(await context.current.pinRows(kept, () => isCurrent(work))) || !isCurrent(work)) {
      return
    }
    try {
      if ((await context.current.save(next, preview, latest)) && isCurrent(work)) {
        setDraft(null)
        setReview(null)
      }
    } catch (error) {
      if (!errorMessage(error).includes(WORKSPACE_CLEANUP_RULES_CHANGED)) {
        throw error
      }
      const current = await context.current.readLatest()
      if (current && isCurrent(work)) {
        const rules = mergeWorkspaceCleanupRuleDraft(intent.before, intent.rules, current)
        const refreshed = await context.current.previewRules(rules)
        if (isCurrent(work)) {
          setReview(createReview(work, intent, current, rules, refreshed))
        }
      }
    }
  }

  const reportFailure = (work: Operation, error: unknown): void => {
    if (isCurrent(work)) {
      toast.error(
        t(
          'components.settings.workspaceCleanup.draft.applyFailed',
          "Couldn't apply the cleanup changes."
        ),
        { description: errorMessage(error) }
      )
    }
  }

  const apply = async (): Promise<void> => {
    if (!dirty || !currentDraft || active.current?.ownerKey === options.ownerKey) {
      return
    }
    const work: Operation = {
      ownerKey: options.ownerKey,
      phase: 'checking',
      revision: revision.current
    }
    active.current = work
    setOperation(work)
    try {
      const latest = await context.current.readLatest()
      if (!latest || !isCurrent(work)) {
        return
      }
      const next = mergeWorkspaceCleanupRuleDraft(currentDraft.before, currentDraft.rules, latest)
      const preview = await context.current.previewRules(next)
      if (!isCurrent(work)) {
        return
      }
      const nextReview = createReview(work, currentDraft, latest, next, preview)
      if (nextReview.request.rows.length > 0 || nextReview.request.kind !== 'apply') {
        setReview(nextReview)
      } else {
        await commit(work, currentDraft, latest, next, preview, [])
      }
    } catch (error) {
      reportFailure(work, error)
    } finally {
      finish(work)
    }
  }

  const confirm = async (kept: WorkspaceCleanupPreviewRow[]): Promise<void> => {
    if (
      !review ||
      review.ownerKey !== options.ownerKey ||
      review.revision !== revision.current ||
      active.current?.ownerKey === options.ownerKey
    ) {
      return
    }
    const work: Operation = {
      ownerKey: options.ownerKey,
      phase: 'saving',
      revision: revision.current
    }
    active.current = work
    setOperation(work)
    try {
      await commit(work, review.draft, review.hostRules, review.rules, review.preview, kept)
    } catch (error) {
      reportFailure(work, error)
    } finally {
      finish(work)
    }
  }

  return {
    rules,
    dirty,
    checking: currentOperation?.phase === 'checking',
    saving,
    edit,
    reset,
    apply,
    confirm,
    request:
      review?.ownerKey === options.ownerKey && review.revision === revision.current
        ? review.request
        : null,
    cancelReview: () => setReview(null)
  }
}
