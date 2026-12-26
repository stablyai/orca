import { useCallback, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { toast } from 'sonner'
import { appStoreActions } from '@/store/actions'
import { errorMessage } from '../../../../../shared/errors/error-message'
import type { GitHubWorkItemDetails } from '../../../../../shared/github/work-items/work-item-types'
import type { GitHubDescriptionEdit } from '../../../../../shared/work-items/issue-mutation-types'
import { projectViewErrorMessage } from '../auth-errors/project-view-error-copy'

export function useProjectItemTitleEdit({
  title,
  row,
  cacheKey
}: {
  title: string
  row: { id: string } | null
  cacheKey: string
}) {
  const patchProjectIssueOrPr = appStoreActions.patchProjectIssueOrPr
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [titleSaving, setTitleSaving] = useState(false)
  const titleSaveInFlightRef = useRef(false)

  const commitTitle = useCallback(async () => {
    // Why: a click-away blur during an in-flight Enter save must not send a second patch.
    if (titleSaveInFlightRef.current) {
      return
    }
    const next = titleDraft.trim()
    // Missing rows cannot be addressed; avoid mutation helpers that would only toast Row not found.
    if (!next || next === title || !row) {
      setEditingTitle(false)
      return
    }
    titleSaveInFlightRef.current = true
    setTitleSaving(true)
    try {
      const res = await patchProjectIssueOrPr(cacheKey, row.id, { title: next })
      if (res.ok) {
        setEditingTitle(false)
      } else {
        toast.error(projectViewErrorMessage(res.error))
      }
    } catch (err) {
      toast.error(errorMessage(err))
    }
    titleSaveInFlightRef.current = false
    setTitleSaving(false)
  }, [titleDraft, title, patchProjectIssueOrPr, cacheKey, row])

  return {
    editing: editingTitle,
    draft: titleDraft,
    saving: titleSaving,
    setDraft: setTitleDraft,
    start: () => {
      setTitleDraft(title)
      setEditingTitle(true)
    },
    cancel: () => {
      if (!titleSaving) {
        setEditingTitle(false)
      }
    },
    commit: commitTitle
  }
}

export function useProjectItemBodyEdit({
  body,
  row,
  cacheKey,
  setDetails
}: {
  body: string
  row: { id: string } | null
  cacheKey: string
  setDetails: Dispatch<SetStateAction<GitHubWorkItemDetails | null>>
}) {
  const patchProjectIssueOrPr = appStoreActions.patchProjectIssueOrPr
  const [editingBody, setEditingBody] = useState(false)
  const [bodyDraft, setBodyDraft] = useState('')
  const [bodySaving, setBodySaving] = useState(false)
  const [descriptionEdit, setDescriptionEdit] = useState<GitHubDescriptionEdit>({})
  const commitBody = useCallback(async () => {
    if (bodyDraft === body || !row) {
      setEditingBody(false)
      return
    }
    setBodySaving(true)
    const res = await patchProjectIssueOrPr(cacheKey, row.id, {
      body: bodyDraft,
      ...descriptionEdit
    }).catch((err: unknown) => {
      toast.error(errorMessage(err))
      return null
    })
    setBodySaving(false)
    if (!res?.ok) {
      if (!res?.bodyNotSent) {
        setDescriptionEdit((prev) => ({
          ...prev,
          unconfirmedBodies: [...new Set([...(prev.unconfirmedBodies ?? []), bodyDraft])]
        }))
      }
      if (res) {
        toast.error(projectViewErrorMessage(res.error))
      }
      return
    }
    setDescriptionEdit({})
    setEditingBody(false)
    setDetails((prev) =>
      prev ? { ...prev, body: res.body ?? bodyDraft, bodyImageUrls: res.bodyImageUrls } : prev
    )
  }, [bodyDraft, descriptionEdit, body, patchProjectIssueOrPr, cacheKey, row, setDetails])

  return {
    editing: editingBody,
    draft: bodyDraft,
    saving: bodySaving,
    setDraft: setBodyDraft,
    start: () => {
      setBodyDraft(body)
      setDescriptionEdit((prev) => ({ ...prev, baseBody: body }))
      setEditingBody(true)
    },
    cancel: () => setEditingBody(false),
    commit: commitBody
  }
}
