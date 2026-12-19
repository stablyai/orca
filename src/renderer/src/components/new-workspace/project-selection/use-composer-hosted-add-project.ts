import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  getOverlayFocusOwners,
  restoreFocusOnClose
} from '@/lib/overlay-interaction/overlay-focus-ownership'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { AddRepoDialogEntryRequest } from '@/components/sidebar/project-admission/dialog/add-repo-dialog-types'
import type { AddRepoDialogHostedController } from '@/components/sidebar/project-admission/host-selection/use-add-repo-hosted-controller'

/** Layer Add Project over the composer without unmounting its typed draft or clone/scan work. */
export function useComposerHostedAddProject({
  nameInputRef,
  defaultHostId,
  selectAddedProjectRepo,
  selectAddedProjectGroup
}: {
  nameInputRef?: RefObject<HTMLInputElement | null>
  defaultHostId?: ExecutionHostId | null
  selectAddedProjectRepo: (repoId: string) => void
  selectAddedProjectGroup: (
    projectGroupId: string,
    hostId?: ExecutionHostId
  ) => boolean | Promise<boolean>
}): {
  addProjectOpen: boolean
  addProjectMounted: boolean
  nestedDialogCount: number
  addProjectController: AddRepoDialogHostedController
  handleNestedDialogOpenChange: (nextOpen: boolean) => void
  handleOpenAddProject: () => void
  handleOpenAddProjectEntryRequest: (request: AddRepoDialogEntryRequest) => void
} {
  const [addProjectOpen, setAddProjectOpen] = useState(false)
  const [addProjectMounted, setAddProjectMounted] = useState(false)
  const [addProjectEntryRequest, setAddProjectEntryRequest] =
    useState<AddRepoDialogEntryRequest | null>(null)
  const directPick = useRef<{
    request: AddRepoDialogEntryRequest
    frame?: number
  } | null>(null)
  const [nestedDialogCount, setNestedDialogCount] = useState(0)

  const handleNestedDialogOpenChange = useCallback((nextOpen: boolean): void => {
    setNestedDialogCount((count) => Math.max(0, count + (nextOpen ? 1 : -1)))
  }, [])

  const clearDirectPick = useCallback(() => {
    if (directPick.current?.frame !== undefined) {
      cancelAnimationFrame(directPick.current.frame)
    }
    directPick.current = null
  }, [])
  useLayoutEffect(() => clearDirectPick, [clearDirectPick])

  const handleOpenAddProject = useCallback((): void => {
    clearDirectPick()
    setAddProjectEntryRequest(null)
    setAddProjectMounted(true)
    setAddProjectOpen(true)
  }, [clearDirectPick])

  const handleOpenAddProjectEntryRequest = useCallback(
    (request: AddRepoDialogEntryRequest): void => {
      clearDirectPick()
      if (request.kind === 'picked-local-paths') {
        directPick.current = { request }
      }
      setAddProjectEntryRequest(request)
      setAddProjectMounted(true)
      setAddProjectOpen(true)
    },
    [clearDirectPick]
  )

  const handleProjectAdded = useCallback(
    (repoId: string): void => {
      selectAddedProjectRepo(repoId)
      // Only a direct pick without a dialog lacks a close autofocus event.
      const pick = directPick.current
      if (
        !pick ||
        pick.request !== addProjectEntryRequest ||
        !nameInputRef ||
        pick.frame !== undefined
      ) {
        return
      }
      pick.frame = requestAnimationFrame(() => {
        directPick.current = null
        const input = nameInputRef.current
        if (!input?.isConnected) {
          return
        }
        const { activeElement, body, documentElement } = input.ownerDocument
        if (
          activeElement?.isConnected &&
          activeElement !== body &&
          activeElement !== documentElement
        ) {
          return
        }
        if (getOverlayFocusOwners(input).length === 0) {
          input.focus()
        }
      })
    },
    [addProjectEntryRequest, nameInputRef, selectAddedProjectRepo]
  )

  const addProjectController = useMemo<AddRepoDialogHostedController>(
    () => ({
      open: addProjectOpen,
      onOpenChange: setAddProjectOpen,
      entryRequest: addProjectEntryRequest,
      defaultHostId,
      onProjectAdded: handleProjectAdded,
      onDialogShown: clearDirectPick,
      onProjectGroupImported: selectAddedProjectGroup,
      // The original combobox row may have unmounted.
      onCloseAutoFocus: (event: Event) =>
        restoreFocusOnClose(event, () => nameInputRef?.current?.focus())
    }),
    [
      addProjectEntryRequest,
      addProjectOpen,
      defaultHostId,
      nameInputRef,
      handleProjectAdded,
      clearDirectPick,
      selectAddedProjectGroup
    ]
  )

  return {
    addProjectOpen,
    addProjectMounted,
    nestedDialogCount,
    addProjectController,
    handleNestedDialogOpenChange,
    handleOpenAddProject,
    handleOpenAddProjectEntryRequest
  }
}
