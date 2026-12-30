/** Local patch (item 188, S2): editable draft state synced from the server Matter issue. */
import { useState } from 'react'
import type { MatterIssue } from '#shared/matter/matter-types'

export type MatterFieldPatch = {
  title?: string
  issueType?: string
  priority?: string | null
  areas?: string[]
  labels?: string[]
  startDate?: string | null
  dueDate?: string | null
}

export const splitMatterList = (value: string): string[] =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)

const joinMatterList = (values: readonly string[] | undefined): string => (values ?? []).join(', ')

const sameList = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => {
  const left = a ?? []
  const right = b ?? []
  return left.length === right.length && left.every((value, index) => value === right[index])
}

// Fields and status share Matter's `rev` domain; a section may rebase on the saved rev only when
// the sibling section's server values did not move in the same response.
const sameFields = (a: MatterIssue, b: MatterIssue): boolean =>
  a.title === b.title &&
  a.issueType === b.issueType &&
  (a.priority ?? null) === (b.priority ?? null) &&
  sameList(a.areas, b.areas) &&
  sameList(a.labels, b.labels) &&
  (a.startDate ?? null) === (b.startDate ?? null) &&
  (a.dueDate ?? null) === (b.dueDate ?? null)

// Callers key the editor on issue.id only; each save reconciles just its own section so other drafts survive.
export function useMatterIssueDraft(issue: MatterIssue) {
  const [title, setTitle] = useState(issue.title)
  const [issueType, setIssueType] = useState(issue.issueType)
  const [priority, setPriority] = useState(issue.priority ?? 'none')
  const [labels, setLabels] = useState(joinMatterList(issue.labels))
  const [areas, setAreas] = useState(joinMatterList(issue.areas))
  const [startDate, setStartDate] = useState(issue.startDate ?? '')
  const [dueDate, setDueDate] = useState(issue.dueDate ?? '')
  const [status, setStatus] = useState(issue.status)
  const [md, setMd] = useState(issue.md ?? '')
  const [selectedAssignees, setSelectedAssignees] = useState<string[]>(issue.assignees)
  // Each section saves against the revision its draft was opened/edited from; another section's
  // save never advances this base, so a stale draft conflicts instead of overwriting a teammate.
  const [fieldsBaseRev, setFieldsBaseRev] = useState(issue.rev)
  const [statusBaseRev, setStatusBaseRev] = useState(issue.rev)
  const [contentBaseRev, setContentBaseRev] = useState(issue.contentRev)
  const fieldsDirty =
    title.trim() !== issue.title ||
    issueType !== issue.issueType ||
    (priority === 'none' ? null : priority) !== (issue.priority ?? null) ||
    labels !== joinMatterList(issue.labels) ||
    areas !== joinMatterList(issue.areas) ||
    startDate !== (issue.startDate ?? '') ||
    dueDate !== (issue.dueDate ?? '')
  const contentDirty = md !== (issue.md ?? '')
  const statusDirty = status !== issue.status
  const assigneesDirty = selectedAssignees.join('\u0000') !== issue.assignees.join('\u0000')

  const toggleAssignee = (memberId: string): void => {
    setSelectedAssignees((current) =>
      current.includes(memberId) ? current.filter((id) => id !== memberId) : [...current, memberId]
    )
  }

  const reconcileFields = (saved: MatterIssue): void => {
    setTitle(saved.title)
    setIssueType(saved.issueType)
    setPriority(saved.priority ?? 'none')
    setLabels(joinMatterList(saved.labels))
    setAreas(joinMatterList(saved.areas))
    setStartDate(saved.startDate ?? '')
    setDueDate(saved.dueDate ?? '')
    setFieldsBaseRev(saved.rev)
    if (saved.status === issue.status) {
      setStatusBaseRev(saved.rev)
    }
  }

  const reconcileContent = (saved: MatterIssue): void => {
    setMd(saved.md ?? '')
    setContentBaseRev(saved.contentRev)
  }

  const reconcileStatus = (saved: MatterIssue): void => {
    setStatus(saved.status)
    setStatusBaseRev(saved.rev)
    if (sameFields(saved, issue)) {
      setFieldsBaseRev(saved.rev)
    }
  }

  const reconcileAssignees = (saved: MatterIssue): void => {
    setSelectedAssignees(saved.assignees)
  }

  const buildFieldsPatch = (): MatterFieldPatch | null => {
    if (!title.trim()) {
      return null
    }
    return {
      title: title.trim(),
      issueType: issueType.trim() || issue.issueType,
      priority: priority === 'none' ? null : priority,
      areas: splitMatterList(areas),
      labels: splitMatterList(labels),
      startDate: startDate || null,
      dueDate: dueDate || null
    }
  }

  return {
    title,
    setTitle,
    issueType,
    setIssueType,
    priority,
    setPriority,
    labels,
    setLabels,
    areas,
    setAreas,
    startDate,
    setStartDate,
    dueDate,
    setDueDate,
    status,
    setStatus,
    md,
    setMd,
    selectedAssignees,
    fieldsDirty,
    contentDirty,
    statusDirty,
    assigneesDirty,
    fieldsBaseRev,
    statusBaseRev,
    contentBaseRev,
    toggleAssignee,
    buildFieldsPatch,
    reconcileFields,
    reconcileContent,
    reconcileStatus,
    reconcileAssignees
  }
}

export type MatterIssueDraft = ReturnType<typeof useMatterIssueDraft>
