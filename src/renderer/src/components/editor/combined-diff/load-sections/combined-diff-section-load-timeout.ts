import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { GitDiffResult } from '../../../../../../shared/git/diff/git-diff-compare-types'

// Why: local Electron IPC has no RPC timeout; a hung git diff must become a retryable row error, not permanent "Loading...".
const COMBINED_DIFF_SECTION_LOAD_TIMEOUT_MS = 30_000

class CombinedDiffSectionLoadTimeoutError extends Error {
  constructor() {
    super('Diff did not finish loading.')
    this.name = 'CombinedDiffSectionLoadTimeoutError'
  }
}

export function withDiffSectionLoadTimeout<T>(promise: Promise<T>): Promise<T> {
  let timeoutId: number | null = null

  const timeoutPromise = new Promise<T>((_, reject) => {
    timeoutId = window.setTimeout(() => {
      reject(new CombinedDiffSectionLoadTimeoutError())
    }, COMBINED_DIFF_SECTION_LOAD_TIMEOUT_MS)
  })

  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId)
    }
  })
}

// A failed read shows an empty text diff beside the row error.
export function getDiffSectionLoadErrorResult(): GitDiffResult {
  return {
    kind: 'text',
    originalContent: '',
    modifiedContent: '',
    originalIsBinary: false,
    modifiedIsBinary: false
  }
}

export function getDiffSectionLoadErrorMessage(error: unknown): string {
  if (error instanceof CombinedDiffSectionLoadTimeoutError) {
    return translate(
      'auto.components.editor.CombinedDiffViewer.diffLoadTimedOut',
      'Diff did not finish loading.'
    )
  }
  return (
    readIpcErrorDetail(error) ??
    translate('auto.components.editor.CombinedDiffViewer.diffLoadFailed', 'Unable to load diff.')
  )
}
