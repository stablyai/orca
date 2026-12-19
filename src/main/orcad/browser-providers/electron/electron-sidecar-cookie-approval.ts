import { BrowserError } from '../../../browser/browser-error'
import { BROWSER_COOKIE_AGENT_APPROVAL_RUNTIME_CAPABILITY } from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import type {
  ElectronSidecarPage,
  ElectronSidecarTabRegistry
} from './electron-sidecar-tab-registry'

const AGENT_COOKIE_APPROVAL_TIMEOUT_MS = 135_000

export function prepareSidecarAgentCookieApproval(args: {
  method: string
  original: Record<string, unknown>
  params: Record<string, unknown>
  capabilities: readonly string[]
  tabs: ElectronSidecarTabRegistry
  worktreeId: string | undefined
}): { targetPage?: ElectronSidecarPage; timeoutMs?: number } {
  const { method, original, params, capabilities, tabs, worktreeId } = args
  if (
    original.agentApproval !== true ||
    (method !== 'browserProfileImportFromBrowser' && method !== 'browserProfileRefreshCookies')
  ) {
    return {}
  }
  if (!capabilities.includes(BROWSER_COOKIE_AGENT_APPROVAL_RUNTIME_CAPABILITY)) {
    throw new BrowserError(
      'browser_unsupported',
      'Update Quibo on this server to approve agent cookie imports.'
    )
  }
  const targetPage =
    typeof original.browserPageId === 'string'
      ? tabs.require(original.browserPageId, worktreeId)
      : undefined
  if (targetPage) {
    params.browserPageId = targetPage.sidecarPageId
  }
  return { targetPage, timeoutMs: AGENT_COOKIE_APPROVAL_TIMEOUT_MS }
}
