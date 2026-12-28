import type { ComposerSubmitOutcome } from '@/hooks/composer-state/workspace-target/composer-target-store'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { sameNativeChatComposerDraftImages } from '@/store/native-chat/drafts/native-chat-composer-draft-comparison'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  currentStartPage,
  findStartPage,
  startPageDraftScope
} from '@/store/slices/ui/start-page-state'
import type { ComposerModalData } from '../new-workspace/composer/composer-modal-data'

/** The form is done with a page: what it did not hand over stays a draft. */
export function settleStartPage(
  id: number,
  outcome: ComposerSubmitOutcome,
  submitted: NativeChatComposerDraft | null = null
): void {
  const page = useAppStore.getState().startPages.find((candidate) => candidate.id === id)
  if (!page) {
    return
  }
  const task = readNativeChatComposerDraft(startPageDraftScope(page))
  const holdsTask = task.text.trim() !== '' || task.images.length > 0
  const { draft } = currentStartPage(page)
  const edited =
    submitted &&
    (task.text !== submitted.text ||
      !sameNativeChatComposerDraftImages(task.images, submitted.images))
  const untold = holdsTask && draft.startsTerminal === true
  if (outcome !== 'elsewhere' && untold) {
    appStoreActions.parkStartPage(id, withDefaultAgent(draft.resume))
  } else if (outcome === 'creating' || (holdsTask && (outcome === 'elsewhere' || edited))) {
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
