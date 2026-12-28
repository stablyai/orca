import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { ComposerSubmitOutcome } from '@/hooks/composer-state/workspace-target/composer-target-store'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { sameNativeChatComposerDraftContent } from '@/store/native-chat/drafts/native-chat-composer-draft-comparison'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  currentStartPage,
  findStartPage,
  startPageDraftScope,
  type StartPageState
} from '@/store/slices/ui/start-page-state'
import type { ComposerModalData } from '../new-workspace/composer/composer-modal-data'

/** The form is done with a page: what it did not hand over stays a draft. `scope` finds the draft of a
 *  page that was put away meanwhile. */
export function settleStartPage(
  id: number,
  outcome: ComposerSubmitOutcome,
  submitted: NativeChatComposerDraft | null = null,
  scope?: string
): void {
  const page = useAppStore.getState().startPages.find((candidate) => candidate.id === id)
  if (!page) {
    if (outcome === 'created' && scope) {
      finishPutAwayDraft(scope, submitted)
    }
    return
  }
  if (outcome === 'sending') {
    appStoreActions.parkStartPage(id)
    return
  }
  if (outcome === 'unsent' || outcome === 'needs-choice') {
    offerDraft(page, outcome === 'needs-choice')
    return
  }
  const task = readNativeChatComposerDraft(startPageDraftScope(page))
  const holdsTask = taskIsWritten(task)
  const { draft } = currentStartPage(page)
  const edited = submitted && !sameNativeChatComposerDraftContent(task, submitted)
  const untold = holdsTask && draft.startsTerminal === true
  if (outcome !== 'elsewhere' && untold) {
    appStoreActions.parkStartPage(id, withDefaultAgent(draft.resume))
  } else if (outcome === 'creating' || (holdsTask && (outcome === 'elsewhere' || edited))) {
    appStoreActions.parkStartPage(id)
  } else {
    appStoreActions.closeStartPage(id)
  }
}

const taskIsWritten = ({ text, images }: NativeChatComposerDraft): boolean =>
  text.trim() !== '' || images.length > 0

function finishPutAwayDraft(scope: string, submitted: NativeChatComposerDraft | null): void {
  const sent = submitted ?? readNativeChatComposerDraft(scope)
  // A plain terminal was sent its command alone, never the task beside it.
  if (submitted || !taskIsWritten(sent)) {
    appStoreActions.finishStartPageDraft({ ...sent, scope })
  }
}

/** The launch says why it failed; this is the way back to what was written for it. */
function offerDraft(page: StartPageState, asks: boolean): void {
  const scope = startPageDraftScope(page)
  const { text } = currentStartPage(page).draft
  // A blank page has nothing to keep or go back to.
  if (text === '') {
    if (asks) {
      toast.message(
        translate(
          'auto.lib.composerCreateHandoff.needsInput',
          'Worktree was not created because it needs more input.'
        )
      )
    }
    return
  }
  toast.message(
    translate('startPage.keptAsDraft', "This didn't go through, so Orca kept it as a draft."),
    {
      description: text,
      action: {
        label: translate('auto.lib.composerCreateHandoff.reopen', 'Reopen'),
        onClick: () => {
          reopenStartPage(scope)
        }
      }
    }
  )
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
