import { toast } from 'sonner'
import type { ComposerSubmitOutcome } from '@/hooks/composer-state/workspace-target/composer-target-store'
import type { Translate } from '@/i18n/use-translate'
import type { PendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation'
import { useAppStore } from '@/store'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  findStartPage,
  hasDraftRow,
  startPageDraftScope,
  type StartPageState
} from '@/store/slices/ui/start-page-state'
import type { ComposerModalData } from '../new-workspace/composer/composer-modal-data'

/** Its workspace is being made; should that fail, the page is a Draft row again. */
function isBeingCreated(
  page: StartPageState,
  creations: Readonly<Record<string, PendingWorktreeCreation>>
): boolean {
  const scope = startPageDraftScope(page)
  return Object.values(creations).some(
    ({ status, request }) => status === 'creating' && request.startPageDraft?.scope === scope
  )
}

/** Pages the user has left with something typed, newest first, each one a Draft row. */
export function useStartPageDrafts(): StartPageState[] {
  return useAppStoreFields(
    ['startPages', 'pendingWorktreeCreations'],
    useShallow(({ startPages, pendingWorktreeCreations }) =>
      startPages
        .filter((page) => hasDraftRow(page) && !isBeingCreated(page, pendingWorktreeCreations))
        .toSorted((a, b) => b.createdAt - a.createdAt)
    )
  )
}

/** The form is done with a page: what it did not hand over stays a draft. */
export function settleStartPage(id: number, outcome: ComposerSubmitOutcome): void {
  const page = useAppStore.getState().startPages.find((candidate) => candidate.id === id)
  if (!page) {
    return
  }
  const task = readNativeChatComposerDraft(startPageDraftScope(page))
  const holdsTask = task.text.trim() !== '' || task.images.length > 0
  const untold = holdsTask && page.draft.startsTerminal === true
  if (outcome !== 'elsewhere' && untold) {
    appStoreActions.parkStartPage(id, withDefaultAgent(page.draft.resume))
  } else if (outcome === 'creating' || (outcome === 'elsewhere' && holdsTask)) {
    appStoreActions.parkStartPage(id)
  } else {
    appStoreActions.closeStartPage(id)
  }
}

/** With the terminal still picked, the reopened page would show no sign of its task. */
function withDefaultAgent(resume: ComposerModalData): Record<string, unknown> {
  const { resumed, recovery: _recovery, ...rest } = resume
  return { ...rest, resumed: resumed && { ...resumed, agent: undefined, command: '' } }
}

/** False once the page is gone. */
export function reopenStartPage(scope: string): boolean {
  const page = findStartPage(useAppStore.getState().startPages, scope)
  if (page) {
    appStoreActions.showStartPage(page.id)
  }
  return page !== undefined
}

export function discardStartPageDraft(id: number, t: Translate): void {
  appStoreActions.setStartPageDiscarded(id, true)
  let undone = false
  const settle = (): void => {
    if (!undone) {
      appStoreActions.closeStartPage(id)
    }
  }
  toast(t('startPage.draftDiscarded', 'Draft discarded'), {
    action: {
      label: t('startPage.undo', 'Undo'),
      onClick: () => {
        undone = true
        appStoreActions.setStartPageDiscarded(id, false)
      }
    },
    onAutoClose: settle,
    onDismiss: settle
  })
}
