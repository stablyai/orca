import { translate } from '../i18n/mobile-i18n'
import { captureMobileFileMutationOwnership } from '../files/mutation-ownership/mobile-file-mutation-ownership'
import { browserReload } from '../browser/page-interaction/mobile-browser-command-operations'
import {
  useMobileSessionBrowserCreate,
  type BrowserCreateScope
} from '../browser/tab-navigation/use-mobile-session-browser-create'
import { sourceFileOpenRun } from '../files/session-documents/mobile-source-file-open-operations'
import { sessionMarkdownNoteCreate } from '../files/session-documents/mobile-markdown-tab-operations'
import { interpretOrThrowRefusalMessage } from '../transport/rpc/rpc-refusal-message'
import { isFileExistsErrorMessage } from '../files/mutation-ownership/file-exists-error'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import type { MobileSessionTerminalCreateActionsModel } from '../terminal/session/creation/use-mobile-session-terminal-create-actions'

export function useMobileSessionContentCreateActions(scope: BrowserCreateScope) {
  const {
    worktreeId,
    client,
    creatingMarkdown,
    setCreatingMarkdown,
    setCreateError,
    scheduleDelayedAction,
    showToast,
    fetchSessionTabs
  } = scope
  const handleCreateBrowser = useMobileSessionBrowserCreate(scope)

  async function handleCreateMarkdownNote() {
    if (!client || creatingMarkdown) {
      return
    }

    setCreatingMarkdown(true)
    setCreateError('')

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
        scheduleDelayedAction(() => void fetchSessionTabs(), 300)
        return
      }
      throw new Error(
        translate(
          'session.useContentCreateActions.untitledNoteCreateFailed',
          'Unable to create untitled markdown note'
        )
      )
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : translate(
              'session.useContentCreateActions.noteCreateFailed',
              'Failed to create markdown note'
            )
      setCreateError(message)
      showToast(message, 1800)
    } finally {
      setCreatingMarkdown(false)
    }
  }

  async function handleBrowserHardReload(tab: Extract<MobileSessionTab, { type: 'browser' }>) {
    if (!client || !tab.browserPageId) {
      showToast(
        translate(
          'session.useContentCreateActions.browserUnavailable',
          'Browser page is not available yet.'
        ),
        1500
      )
      return
    }
    try {
      const response = await browserReload.request(
        client,
        { worktree: `id:${worktreeId}`, page: tab.browserPageId, ignoreCache: true },
        { timeoutMs: 15_000 }
      )
      interpretOrThrowRefusalMessage(() => browserReload.interpret(response), '')
      scheduleDelayedAction(() => void fetchSessionTabs(), 250)
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : translate(
              'session.useContentCreateActions.browserCommandFailed',
              'Browser command failed'
            )
      showToast(message, 1600)
    }
  }
  return {
    handleCreateMarkdownNote,
    handleCreateBrowser,
    handleBrowserHardReload
  }
}

export type MobileSessionContentCreateActionsModel = MobileSessionTerminalCreateActionsModel &
  ReturnType<typeof useMobileSessionContentCreateActions>
