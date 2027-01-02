import type { MobileSessionGroups } from './mobile-session-groups'
import { FILE_MUTATION_OWNERSHIP_UPDATE_REQUIRED_MESSAGE } from '#shared/file-access/files-runtime-capabilities'
import { failToast } from '../components/feedback/fail-toast'
import { isFileExistsErrorMessage } from '../files/mutation-ownership/file-exists-error'
import { captureMobileFileMutationOwnership } from '../files/mutation-ownership/mobile-file-mutation-ownership'
import { sessionMarkdownNoteCreate } from '../files/session-documents/mobile-markdown-tab-operations'
import { sourceFileOpenRun } from '../files/session-documents/mobile-source-file-open-operations'
import { useHostUpdateToast } from '../host-update-notice/HostUpdateNotice'
import { translate } from '../i18n/mobile-i18n'
import { triggerError } from '../platform/haptics/haptics'
import { interpretOrThrowRefusalMessage } from '../transport/rpc/rpc-refusal-message'

/** Makes an untitled Markdown note in the workspace and opens it. */
export function useCreateMarkdownNote(
  scope: Pick<
    MobileSessionGroups,
    | 'route'
    | 'connection'
    | 'creation'
    | 'feedback'
    | 'selection'
    | 'tabState'
    | 'tabReconciliation'
  >
) {
  const { worktreeId } = scope.route
  const { client } = scope.connection
  const { creatingMarkdown, setCreatingMarkdown, setCreateError } = scope.creation
  const { scheduleDelayedAction, showToast } = scope.feedback
  const { switchSessionTabRef } = scope.selection
  const { sessionTabsRef, tabSwitchSeqRef } = scope.tabState
  const { fetchSessionTabs } = scope.tabReconciliation
  const hostUpdate = useHostUpdateToast()
  return async function handleCreateMarkdownNote() {
    if (!client || creatingMarkdown) {
      return
    }

    setCreatingMarkdown(true)
    setCreateError('')
    const switchSeq = ++tabSwitchSeqRef.current
    // The phone keeps its own tab when the computer opens one, so it picks the note itself, unless the
    // person went to another tab meanwhile.
    const showNote = async (relativePath: string): Promise<void> => {
      if (tabSwitchSeqRef.current !== switchSeq) {
        return
      }
      await fetchSessionTabs()
      const note = sessionTabsRef.current.find(
        (tab) => tab.type === 'markdown' && tab.relativePath === relativePath
      )
      if (note && tabSwitchSeqRef.current === switchSeq) {
        switchSessionTabRef.current?.(note)
      }
    }

    try {
      const worktree = `id:${worktreeId}`
      const mutationOwnership = await captureMobileFileMutationOwnership(client, worktree)
      for (let attempt = 1; attempt <= 100; attempt += 1) {
        const relativePath = attempt === 1 ? 'untitled.md' : `untitled-${attempt}.md`
        const createResponse = await sessionMarkdownNoteCreate.request(
          client,
          { worktree, relativePath, ...mutationOwnership },
          { timeoutMs: 15_000 }
        )
        if (!createResponse.ok) {
          const message = createResponse.error.message
          if (isFileExistsErrorMessage(message) && attempt < 100) {
            continue
          }
          throw new Error(
            message ||
              translate(
                'session.useContentCreateActions.noteCreateFailed',
                'Failed to create markdown note'
              )
          )
        }

        const openResponse = await sourceFileOpenRun.request(
          client,
          { worktree, relativePath },
          { timeoutMs: 15_000 }
        )
        interpretOrThrowRefusalMessage(() => sourceFileOpenRun.interpret(openResponse), '')
        // The computer lists the tab a moment after its answer.
        for (const delayMs of [300, 900, 1800]) {
          scheduleDelayedAction(() => void showNote(relativePath), delayMs)
        }
        return
      }
      throw new Error(
        translate(
          'session.useContentCreateActions.untitledNoteCreateFailed',
          'Unable to create untitled markdown note'
        )
      )
    } catch (err) {
      if (err instanceof Error && err.message === FILE_MUTATION_OWNERSHIP_UPDATE_REQUIRED_MESSAGE) {
        setCreateError(hostUpdate.message)
        triggerError()
        showToast(hostUpdate, 3000)
        return
      }
      const message =
        err instanceof Error
          ? err.message
          : translate(
              'session.useContentCreateActions.noteCreateFailed',
              'Failed to create markdown note'
            )
      setCreateError(message)
      failToast(showToast, message, 1800)
    } finally {
      setCreatingMarkdown(false)
    }
  }
}
