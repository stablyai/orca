import { BROWSER_CLIENT_PROFILE_SWITCH_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-profile-switch-protocol'
import {
  BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
  BROWSER_CLIENT_PAGE_LAZY_INITIALIZATION_CAPABILITY
} from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import type { BrowserClientHostCommandEvent } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import {
  BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY,
  BROWSER_CLIENT_EXPECT_URL_HOST_CAPABILITY,
  BROWSER_CLIENT_MOUSE_CLICK_EXPECT_URL_HOST_CAPABILITY
} from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import { BROWSER_EXPECT_URL_UNSUPPORTED_CODE } from '../../../../shared/browser/client-hosting/browser-expected-url'
import { BrowserError } from '../../../browser/browser-error'
import { BROWSER_CLIENT_FILE_CHANNEL_HOST_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-file-channel-protocol'
import { BROWSER_CLIENT_POPUP_PAGES_HOST_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import {
  BROWSER_CLIENT_FILE_CHANNEL_REQUIRED_ERROR,
  requiresBrowserClientFileChannel
} from '../../../../shared/browser/client-hosting/browser-client-file-channel-methods'
import type { BrowserHostLease } from '../leases/browser-host-lease-records'

export function assertBrowserHostPageCommandAdmission(
  lease: BrowserHostLease,
  command: BrowserClientHostCommandEvent['command'],
  requireExecutionHost: (executionHostKey: string) => void
): void {
  if (!lease.hostCapabilities.includes(BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY)) {
    if (command.type === 'navigate' && command.url.length > 8192) {
      throw new Error('browser_host_navigation_url_too_long')
    }
    if (command.type === 'createPage' && command.initialUrl !== undefined) {
      throw new Error('browser_host_page_initialization_unsupported')
    }
  }
  if (
    command.type === 'createPage' &&
    command.deferred === true &&
    (!lease.hostCapabilities.includes(BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY) ||
      !lease.hostCapabilities.includes(BROWSER_CLIENT_PAGE_LAZY_INITIALIZATION_CAPABILITY))
  ) {
    throw new Error('browser_host_page_lazy_initialization_unsupported')
  }
  if (
    command.type === 'switchProfile' &&
    !lease.hostCapabilities.includes(BROWSER_CLIENT_PROFILE_SWITCH_CAPABILITY)
  ) {
    throw new Error('browser_host_profile_switch_unsupported')
  }
  if (
    command.type !== 'createPage' &&
    command.type !== 'navigate' &&
    command.type !== 'automation' &&
    command.type !== 'closePopup' &&
    lease.pageReconciliationProtocolVersion !== 1
  ) {
    throw new Error('browser_host_reconciliation_protocol_required')
  }
  if (
    (command.type === 'closePopup' ||
      (command.type === 'automation' && command.popupPageId !== undefined)) &&
    !lease.hostCapabilities.includes(BROWSER_CLIENT_POPUP_PAGES_HOST_CAPABILITY)
  ) {
    throw new BrowserError(
      'browser_command_unavailable',
      'The client hosting this page does not support client-hosted popup commands. Update Orca on that client.'
    )
  }
  if (
    command.type === 'createPage' ||
    command.type === 'reclaimPage' ||
    command.type === 'restorePage'
  ) {
    requireExecutionHost(command.executionHostKey)
  }
  if (
    command.type === 'automation' &&
    !lease.hostCapabilities.includes(BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY)
  ) {
    throw new Error('browser_host_capability_unavailable')
  }
  if (
    command.type === 'automation' &&
    command.params.expectUrl !== undefined &&
    (!lease.hostCapabilities.includes(BROWSER_CLIENT_EXPECT_URL_HOST_CAPABILITY) ||
      (command.method === 'browser.mouseClick' &&
        !lease.hostCapabilities.includes(BROWSER_CLIENT_MOUSE_CLICK_EXPECT_URL_HOST_CAPABILITY)))
  ) {
    throw new BrowserError(
      BROWSER_EXPECT_URL_UNSUPPORTED_CODE,
      'The client hosting this page cannot check --expect-url. Update Orca on that client or drop the flag.'
    )
  }
  if (
    command.type === 'automation' &&
    command.agent !== false &&
    command.method === 'browser.mouseClick' &&
    !lease.hostCapabilities.includes(BROWSER_CLIENT_MOUSE_CLICK_EXPECT_URL_HOST_CAPABILITY)
  ) {
    throw new BrowserError(
      'browser_command_unavailable',
      'The client hosting this page is too old for atomic `orca mouse click`. Update Orca on that client.'
    )
  }
  if (
    command.type === 'automation' &&
    command.agent !== false &&
    (command.method === 'browser.mouseDown' || command.method === 'browser.mouseUp') &&
    (command.params.x !== undefined || command.params.y !== undefined) &&
    !lease.hostCapabilities.includes(BROWSER_CLIENT_MOUSE_CLICK_EXPECT_URL_HOST_CAPABILITY)
  ) {
    throw new BrowserError(
      'browser_command_unavailable',
      'The client hosting this page is too old for positioned mouse down/up. Update Orca on that client or run `orca mouse move` first.'
    )
  }
  if (
    command.type === 'automation' &&
    requiresBrowserClientFileChannel(command.method) &&
    (lease.fileChannelProtocolVersion !== 1 ||
      !lease.hostCapabilities.includes(BROWSER_CLIENT_FILE_CHANNEL_HOST_CAPABILITY))
  ) {
    throw new Error(BROWSER_CLIENT_FILE_CHANNEL_REQUIRED_ERROR)
  }
}
