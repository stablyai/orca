import { useMemo, useReducer, type SetStateAction } from 'react'
import {
  useTaskCreationDraftRetention,
  type LinearIssueForm,
  linearIssueFormPickerDefaults as pickerDefaults,
  sameLinearIssueFormSignature as sameSignature,
  linearIssueFormSignature as signatureOf,
  completeLinearIssueForm,
  handoffLinearIssueForm as handoff
} from '@/components/task-page/creation/use-task-creation-draft-retention'
import { writeNewLinearIssueDraft } from '../../task-page-draft-storage'

type FormAction = (value: LinearIssueForm, target: string) => LinearIssueForm
export function useLinearIssueCreationForm(
  runtime: string,
  initial = { open: false, title: '', body: '' }
) {
  const [form, update] = useReducer(
    (previous: LinearIssueForm, action: FormAction) => action(previous, runtime),
    {
      ...initial,
      ...pickerDefaults,
      runtime,
      attempt: null,
      occurrence: {},
      titleContributor: {},
      bodyContributor: {},
      retirement: null
    }
  )
  const retention = useTaskCreationDraftRetention({
    open: form.open,
    signature: form.open ? form : (form.retirement ?? form),
    sameSignature,
    draft: {
      title: (form.open ? form : (form.retirement ?? form)).title,
      body: (form.open ? form : (form.retirement ?? form)).body
    },
    writeDraft: writeNewLinearIssueDraft
  })
  const commands = useMemo(() => {
    const field =
      <
        K extends keyof Pick<
          LinearIssueForm,
          'open' | 'title' | 'body' | keyof typeof pickerDefaults
        >
      >(
        key: K
      ) =>
      (value: SetStateAction<LinearIssueForm[K]>) => {
        const contribution = {}
        update((current, target) => {
          if (current.runtime !== runtime && target !== runtime) {
            return current
          }
          const previous = current.runtime === runtime ? current : handoff(current, runtime)
          const next = typeof value === 'function' ? value(previous[key]) : value
          if (Object.is(next, previous[key])) {
            return previous
          }
          return {
            ...previous,
            runtime,
            [key]: next,
            occurrence: key === 'open' && next ? contribution : previous.occurrence,
            titleContributor: key === 'title' ? contribution : previous.titleContributor,
            bodyContributor: key === 'body' ? contribution : previous.bodyContributor,
            retirement: key === 'open' ? (next ? null : signatureOf(previous)) : previous.retirement
          }
        })
      }
    return {
      setNewLinearIssueOpen: field('open'),
      setNewLinearIssueTitle: field('title'),
      setNewLinearIssueBody: field('body'),
      setNewLinearIssueStateId: field('stateId'),
      setNewLinearIssueAssigneeId: field('assigneeId'),
      setNewLinearIssuePriority: field('priority'),
      setNewLinearIssueProjectId: field('projectId'),
      setNewLinearIssueLabelIds: field('labelIds'),
      completeNewLinearIssueDraft(submitted: ReturnType<typeof retention.capture>) {
        retention.complete(submitted)
        update((previous, target) =>
          completeLinearIssueForm(previous, runtime, target, submitted.signature)
        )
      },
      beginNewLinearIssue: (attempt: NonNullable<LinearIssueForm['attempt']>) =>
        update((previous, target) =>
          target === runtime ? { ...handoff(previous, runtime), attempt } : previous
        ),
      settleNewLinearIssue: (attempt: NonNullable<LinearIssueForm['attempt']>) =>
        update((previous, target) =>
          target === runtime && previous.runtime === runtime && previous.attempt === attempt
            ? { ...previous, attempt: null }
            : previous
        ),
      resetNewLinearIssue: () =>
        update((previous, target) => (target === runtime ? handoff(previous, runtime) : previous))
    }
  }, [retention, runtime])
  return {
    ...commands,
    newLinearIssueOpen: form.open,
    newLinearIssueTitle: form.title,
    newLinearIssueBody: form.body,
    newLinearIssueSubmitting: form.attempt !== null,
    newLinearIssueStateId: form.stateId,
    newLinearIssueAssigneeId: form.assigneeId,
    newLinearIssuePriority: form.priority,
    newLinearIssueProjectId: form.projectId,
    newLinearIssueLabelIds: form.labelIds,
    captureNewLinearIssueDraft: retention.capture
  }
}
