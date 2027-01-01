import { toast } from 'sonner'
import type {
  PerforceChangelist,
  PerforceEntry,
  PerforceOperationResult,
  PerforceShelvedFile
} from '../../../../../shared/perforce/perforce-types'
import type { PerforceSettings } from '../../../../../shared/perforce/perforce-settings'
import type { ChangelistActions } from './perforce-changelist-section'
import {
  generatePerforceDescription,
  perforceOperationsFor,
  type PerforceWorkspaceTarget
} from '../../../runtime/runtime-perforce-client'
import { useTranslate } from '@/i18n/use-translate'
import { perforceActionMessages as actionMessages } from './perforce-action-messages'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { perforceAsk } from './perforce-confirm'

type Run = (
  operation: () => Promise<PerforceOperationResult>,
  successMessage?: string
) => Promise<boolean>

const paths = (entries: PerforceEntry[]): string[] => entries.map((entry) => entry.path)

/** Mutations behind the changelist headers and file menus: shelving, submitting, deleting, AI descriptions. */
export function usePerforceChangelistActions({
  target,
  run,
  busy,
  settings,
  openShelvedFile
}: {
  target: PerforceWorkspaceTarget
  busy: boolean
  run: Run
  settings: PerforceSettings
  openShelvedFile: (file: PerforceShelvedFile, changelist: number, viewOnly: boolean) => void
}) {
  const t = useTranslate()
  // Why wake: every p4 here is the user's own act, which may wake an idle-stopped host.
  const p4 = perforceOperationsFor(target, { wake: true })
  const ask = perforceAsk(useConfirmationDialog())

  const generateDescription = async (
    changelist: 'default' | 'new' | number,
    filePaths: string[]
  ): Promise<string | null> => {
    if (filePaths.length === 0) {
      toast.error(
        t('perforce.ui.openFilesInThisChangelistFirst', 'Open files in this changelist first.')
      )
      return null
    }
    // Why catch: a relay or handler failure rejects, and callers rely on null to re-enable their buttons.
    const result = await generatePerforceDescription(
      target,
      { changelist, filePaths },
      { wake: true }
    ).catch((error: unknown) => ({
      success: false as const,
      error: error instanceof Error ? error.message : String(error)
    }))
    if (!result.success) {
      toast.error(result.error)
      return null
    }
    return result.message
  }

  // Why: p4 refuses to submit a changelist that has a shelf, so a shelved-only changelist is restored and its shelf dropped first; "keep copy" parks the shelf in a new changelist beforehand.
  const submitShelvedOnly = async (
    changelist: PerforceChangelist
  ): Promise<PerforceOperationResult> => {
    const id = changelist.id
    if (settings.shelfAfterSubmit === 'keep-copy') {
      const created = await p4('createChangelist', {
        description: t('perforce.ui.shelfBackupDescription', 'Shelf backup of changelist {{id}}', {
          id
        }),
        filePaths: []
      })
      if (!created.success || !created.changelist) {
        return created
      }
      const backupId = created.changelist
      const copied = await p4('unshelveFrom', {
        sourceChangelist: id,
        changelist: backupId
      })
      if (!copied.success) {
        return copied
      }
      const parked = await p4('shelve', {
        changelist: backupId
      })
      if (!parked.success) {
        return parked
      }
      const mapped = changelist.shelvedFiles.flatMap((file) => (file.path ? [file.path] : []))
      if (mapped.length > 0) {
        await p4('close', {
          filePaths: mapped
        })
      }
    }
    const unshelved = await p4('unshelve', {
      changelist: id
    })
    if (!unshelved.success) {
      return unshelved
    }
    const dropped = await p4('deleteShelf', {
      changelist: id
    })
    return dropped.success
      ? p4('submit', {
          changelist: id
        })
      : dropped
  }

  /** Shelves each selected file into its own changelist, then reverts it. */
  const shelveChanges = (targets: PerforceEntry[]): void => {
    const byChangelist = new Map<number, string[]>()
    for (const file of targets) {
      if (typeof file.changelist === 'number') {
        const paths = byChangelist.get(file.changelist)
        if (paths) {
          paths.push(file.path)
        } else {
          byChangelist.set(file.changelist, [file.path])
        }
      }
    }
    void run(async () => {
      let last: PerforceOperationResult = {
        success: true,
        output: ''
      }
      for (const [changelist, filePaths] of byChangelist) {
        last = await p4('shelveAndRevertFiles', {
          changelist,
          filePaths
        })
        if (!last.success) {
          break
        }
      }
      return last
    }, actionMessages.shelvedChanges())
  }

  const buildActions = (
    changelist: PerforceChangelist,
    files: PerforceEntry[],
    /** Opened files of the changelist outside this folder; p4 submits them too. */
    outsideCount = 0
  ): ChangelistActions => ({
    busy,
    onEditDescription: (description) =>
      run(
        () =>
          p4('editDescription', {
            changelist: changelist.id,
            description
          }),
        actionMessages.descriptionUpdated()
      ),
    onGenerateDescription: () => generateDescription(changelist.id, paths(files)),
    onShelve: () =>
      void run(
        () =>
          p4('shelve', {
            changelist: changelist.id
          }),
        actionMessages.shelved()
      ),
    onUnshelve: () =>
      void run(
        () =>
          p4('unshelve', {
            changelist: changelist.id
          }),
        actionMessages.unshelved()
      ),
    onDiffShelved: (file) => openShelvedFile(file, changelist.id, false),
    onOpenShelved: (file) => openShelvedFile(file, changelist.id, true),
    onUnshelveFile: (file) =>
      void run(
        () =>
          p4('unshelveFiles', {
            changelist: changelist.id,
            depotPaths: [file.depotPath]
          }),
        actionMessages.unshelvedFile()
      ),
    onDeleteWithFiles: () => {
      void ask(
        actionMessages.deleteWithFilesConfirm(changelist.id),
        settings.confirmDestructiveActions,
        t('perforce.ui.deleteChangelist', 'Delete changelist'),
        true
      ).then((confirmed) => {
        if (confirmed) {
          void run(
            () => p4('deleteChangelistWithFiles', { changelist: changelist.id }),
            actionMessages.deletedChangelist(changelist.id)
          )
        }
      })
    },
    onCopyNumber: () => void window.navigator.clipboard.writeText(String(changelist.id)),
    onDeleteShelf: () => {
      void ask(
        actionMessages.deleteShelfConfirm(changelist.id),
        settings.confirmDestructiveActions,
        t('common.delete', 'Delete'),
        true
      ).then((confirmed) => {
        if (confirmed) {
          void run(
            () => p4('deleteShelf', { changelist: changelist.id }),
            actionMessages.shelfDeleted()
          )
        }
      })
    },
    onSubmit: async () => {
      const shelvedOnly = files.length + outsideCount === 0
      const submitLabel = t('perforce.ui.submitChange', 'Submit change')
      const confirmed = shelvedOnly
        ? await ask(
            actionMessages.submitShelvedConfirm(
              changelist.id,
              settings.shelfAfterSubmit === 'keep-copy'
            ),
            settings.confirmShelvedOnlySubmit,
            submitLabel
          )
        : await ask(
            actionMessages.submitChangelistConfirm(changelist.id),
            settings.confirmSubmit,
            submitLabel
          )
      if (!confirmed) {
        return
      }
      void run(
        () =>
          shelvedOnly
            ? submitShelvedOnly(changelist)
            : p4('submit', {
                changelist: changelist.id
              }),
        actionMessages.submittedChangelist(changelist.id)
      )
    },
    onDelete: () =>
      void run(() =>
        p4('deleteChangelist', {
          changelist: changelist.id
        })
      )
  })

  const unshelve = (source: number, changelist: 'default' | number): Promise<boolean> =>
    run(
      () =>
        p4('unshelveFrom', {
          sourceChangelist: source,
          changelist
        }),
      actionMessages.unshelvedChangelist(source)
    )

  const unshelveIntoNew = async (source: number, description: string): Promise<boolean> => {
    let newCl: number | undefined
    const created = await run(() =>
      p4('createChangelist', {
        description,
        filePaths: []
      }).then((r) => {
        newCl = r.changelist
        return r
      })
    )
    if (!created || newCl == null) {
      return false
    }
    return run(
      () =>
        p4('unshelveFrom', {
          sourceChangelist: source,
          changelist: newCl!
        }),
      actionMessages.unshelvedChangelist(source)
    )
  }

  return { ask, generateDescription, shelveChanges, buildActions, unshelve, unshelveIntoNew }
}
