import { useAppStore } from '@/store/index'
import { captureLinkOpenIntent } from '@/lib/links/placement/link-open-intent'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { openFileInBrowserTab } from '@/lib/browser/documents/file-preview'
import type { BrowserOpenOutcome } from '@/lib/browser/navigation/browser-link-destination'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { readNativeChatVisualFile } from './native-chat-visual-read-client'
import type { NativeChatVisualOwner } from './native-chat-visual-owner'

export type OpenVisualResult = { ok: true } | { ok: false; message: string }

/** Opens the visual like any HTML file of the chat's workspace: rendered, its source a click away. */
export function openNativeChatVisualFile(
  owner: NativeChatVisualOwner,
  path: string,
  onLinkOutcome?: (outcome: BrowserOpenOutcome) => void
): OpenVisualResult {
  const isCurrentRequest = beginLinkOpenRequest()
  const linkIntent = captureLinkOpenIntent(useAppStore.getState(), owner.worktreeId, owner.tabId)
  const plan = openFileInBrowserTab({
    filePath: path,
    worktreeId: owner.worktreeId,
    ...(owner.tabId ? { linkContext: { linkIntent, isCurrentRequest }, onLinkOutcome } : {})
  })
  if (plan.status === 'unsupported') {
    return { ok: false, message: plan.message }
  }
  return { ok: true }
}

const BROWSER_TAB_OPEN_OUTCOME_TIMEOUT_MS = 15_000

async function openVisualCompactBrowserTab({
  owner,
  path,
  browserTabFailedMessage
}: {
  owner: NativeChatVisualOwner
  path: string
  browserTabFailedMessage: string
}): Promise<string | null> {
  if (!owner.tabId) {
    const opened = openNativeChatVisualFile(owner, path)
    return opened.ok ? null : opened.message
  }

  let fallbackTimer: ReturnType<typeof setTimeout> | undefined
  try {
    let settle: (result: string | null) => void = () => {}
    let settled = false
    const outcomePromise = new Promise<string | null>((resolve) => {
      settle = (value) => {
        if (!settled) {
          settled = true
          if (fallbackTimer !== undefined) {
            clearTimeout(fallbackTimer)
          }
          resolve(value)
        }
      }
    })
    fallbackTimer = setTimeout(() => {
      settle(browserTabFailedMessage)
    }, BROWSER_TAB_OPEN_OUTCOME_TIMEOUT_MS)

    const opened = openNativeChatVisualFile(owner, path, (outcome) => {
      if (outcome.status === 'opened' || outcome.status === 'superseded') {
        settle(null)
        return
      }
      if (outcome.status === 'unsupported') {
        // Let synchronous `!opened.ok` settle with `plan.message` first when returned together.
        queueMicrotask(() => settle(browserTabFailedMessage))
        return
      }
      settle(browserTabFailedMessage)
    })
    if (!opened.ok) {
      settle(opened.message)
    }
    return await outcomePromise
  } catch (error) {
    if (fallbackTimer !== undefined) {
      clearTimeout(fallbackTimer)
    }
    return error instanceof Error && error.message ? error.message : browserTabFailedMessage
  }
}

async function openVisualCompactDestination({
  owner,
  file,
  destination,
  unavailableMessage,
  systemBrowserFailedMessage,
  browserTabFailedMessage
}: {
  owner: NativeChatVisualOwner
  file: string
  destination: 'browser-tab' | 'system-browser'
  unavailableMessage: string
  systemBrowserFailedMessage: string
  browserTabFailedMessage: string
}): Promise<string | null> {
  let docPath: string
  try {
    const outcome = await readNativeChatVisualFile({
      target: owner.target,
      sessionId: owner.sessionId,
      file
    })
    if (!outcome.ok) {
      return unavailableMessage
    }
    docPath = outcome.document.path
  } catch {
    return unavailableMessage
  }

  if (destination === 'browser-tab') {
    return openVisualCompactBrowserTab({
      owner,
      path: docPath,
      browserTabFailedMessage
    })
  }

  try {
    const opened = await window.api.shell.openFilePath(docPath, LOCAL_EXECUTION_HOST_ID)
    return opened ? null : systemBrowserFailedMessage
  } catch {
    return systemBrowserFailedMessage
  }
}

export async function runCompactVisualOpen({
  onPendingChange,
  onError,
  ...params
}: Parameters<typeof openVisualCompactDestination>[0] & {
  onPendingChange: (pending: boolean) => void
  onError: (message: string | null) => void
}): Promise<void> {
  onPendingChange(true)
  onError(null)
  try {
    const message = await openVisualCompactDestination(params)
    onError(message)
  } finally {
    onPendingChange(false)
  }
}
