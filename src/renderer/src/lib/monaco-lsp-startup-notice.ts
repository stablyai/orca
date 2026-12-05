import { toast } from 'sonner'
import type { LspStartupFailureEvent } from '../../../shared/lsp-types'
import { getCodeBlockLanguageLabel } from '@/components/editor/rich-markdown/code-blocks/rich-markdown-code-block-languages'
import { translate } from '@/i18n/i18n'
import {
  lspStartupNoticeDeduplicator,
  lspStartupNoticeScopeKey
} from './lsp-startup-notice-deduplicator'
import {
  documentIdentityPayload,
  hasLspApi,
  listLspModelContexts,
  retryLspContext
} from './monaco-lsp-documents'

let startupNoticeRegistered = false

async function retryFromStartupNotice(event: LspStartupFailureEvent): Promise<void> {
  if (!hasLspApi()) {
    return
  }
  lspStartupNoticeDeduplicator.clear(event)
  const eventScope = lspStartupNoticeScopeKey(event)
  const matching = Array.from(listLspModelContexts()).filter(
    (context) => lspStartupNoticeScopeKey(context) === eventScope
  )
  const retryIdentity = matching[0]
    ? documentIdentityPayload(matching[0])
    : {
        worktreePath: event.worktreePath,
        filePath: event.worktreePath,
        languageId: event.languageId,
        connectionId: event.connectionId,
        runtimeEnvironmentId: event.runtimeEnvironmentId
      }
  await window.api.lsp.retryServer(retryIdentity)
  await Promise.all(matching.map((context) => retryLspContext(context)))
}

export function registerLspStartupNotice(): void {
  if (startupNoticeRegistered || !hasLspApi() || !window.api.lsp.onStartupFailure) {
    return
  }
  startupNoticeRegistered = true
  window.api.lsp.onStartupFailure((event: LspStartupFailureEvent) => {
    if (!lspStartupNoticeDeduplicator.shouldNotify(event, event.reason)) {
      return
    }
    const toastId = lspStartupNoticeDeduplicator.toastIdFor(event)
    const release = (): void => lspStartupNoticeDeduplicator.releaseToast(event, toastId)
    toast.error(
      translate('lsp.startupFailed', '{{language}} language server failed to start', {
        language: getCodeBlockLanguageLabel(event.languageId)
      }),
      {
        id: toastId,
        description: event.reason,
        // The only retry entry point, so it must not time out.
        duration: Number.POSITIVE_INFINITY,
        onDismiss: release,
        action: {
          label: translate('lsp.tryAgain', 'Try again'),
          onClick: () => {
            release()
            toast.dismiss(toastId)
            void retryFromStartupNotice(event)
          }
        }
      }
    )
  })
}
