/** Local patch (item 188, S2): Matter issue write-back state (conflict-safe, idempotent create). */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { TaskPageGroups } from '../task-page-groups'
import {
  matterCreateIssue,
  matterSetAssignees,
  matterSetStatus,
  matterUpdateContent,
  matterUpdateIssue
} from '@/runtime/matter/runtime-matter-client'
import type { MatterIssue } from '#shared/matter/matter-types'
import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { toast } from 'sonner'

export type MatterFieldPatchInput = {
  title?: string
  issueType?: string
  priority?: string | null
  areas?: string[]
  labels?: string[]
  startDate?: string | null
  dueDate?: string | null
}

export type MatterCreateIssueInput = {
  title: string
  issueType: string
  projectId?: string | null
  md?: string | null
  priority?: string | null
  labels?: string[]
  areas?: string[]
}

type MatterMutationOutcome =
  | { ok: true; issue: MatterIssue }
  | { ok: false; error: string; errorCode?: string }

export function useMatterIssueMutations(args: {
  context: TaskPageGroups['sourceHosts']['matterTaskSourceContext']
  applyIssue: (issue: MatterIssue) => void
  onCreated: (issue: MatterIssue) => void
}) {
  const { context, applyIssue, onCreated } = args
  const [saving, setSaving] = useState(false)
  const [mutationError, setMutationError] = useState<string | null>(null)
  const [newIssueOpen, setNewIssueOpenState] = useState(false)
  // Retries of one create reuse the write id, so a lost reply returns the first issue instead of a duplicate.
  const pendingCreateWriteIdRef = useRef<string | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const mutate = useCallback(
    async (run: () => Promise<MatterMutationOutcome>): Promise<MatterIssue | null> => {
      setSaving(true)
      setMutationError(null)
      const result = await run().catch((caught: unknown) => ({
        ok: false as const,
        error: caught instanceof Error ? caught.message : 'Matter request failed.'
      }))
      if (!mountedRef.current) {
        return null
      }
      setSaving(false)
      if (!result.ok) {
        const message = taskProviderErrorMessage(result)
        setMutationError(message)
        toast.error(message)
        return null
      }
      applyIssue(result.issue)
      return result.issue
    },
    [applyIssue]
  )

  const saveFields = useCallback(
    (issue: MatterIssue, baseRev: number, patch: MatterFieldPatchInput) =>
      mutate(() => matterUpdateIssue({ issueId: issue.id, baseRev, patch }, context)),
    [context, mutate]
  )

  const saveContent = useCallback(
    (issue: MatterIssue, baseContentRev: number, md: string) =>
      mutate(() => matterUpdateContent({ issueId: issue.id, baseContentRev, md }, context)),
    [context, mutate]
  )

  const saveStatus = useCallback(
    (issue: MatterIssue, baseRev: number, status: string) =>
      mutate(() => matterSetStatus({ issueId: issue.id, baseRev, status }, context)),
    [context, mutate]
  )

  const saveAssignees = useCallback(
    (issue: MatterIssue, memberIds: string[]) =>
      mutate(() => matterSetAssignees({ issueId: issue.id, memberIds }, context)),
    [context, mutate]
  )

  const createIssue = useCallback(
    async (input: MatterCreateIssueInput): Promise<MatterIssue | null> => {
      setSaving(true)
      setMutationError(null)
      if (pendingCreateWriteIdRef.current === null) {
        pendingCreateWriteIdRef.current = createNonSecureContextUuid()
      }
      const result = await matterCreateIssue(
        { ...input, clientWriteId: pendingCreateWriteIdRef.current },
        context
      ).catch((caught: unknown) => ({
        ok: false as const,
        error: caught instanceof Error ? caught.message : 'Matter request failed.'
      }))
      if (!mountedRef.current) {
        return null
      }
      setSaving(false)
      if (!result.ok) {
        const message = taskProviderErrorMessage(result)
        setMutationError(message)
        toast.error(message)
        return null
      }
      pendingCreateWriteIdRef.current = null
      onCreated(result.issue)
      setNewIssueOpenState(false)
      return result.issue
    },
    [context, onCreated]
  )

  const setNewIssueOpen = useCallback((open: boolean): void => {
    if (open) {
      pendingCreateWriteIdRef.current = null
    }
    setNewIssueOpenState(open)
  }, [])

  return {
    saving,
    mutationError,
    clearMutationError: useCallback(() => setMutationError(null), []),
    newIssueOpen,
    setNewIssueOpen,
    saveFields,
    saveContent,
    saveStatus,
    saveAssignees,
    createIssue
  }
}
