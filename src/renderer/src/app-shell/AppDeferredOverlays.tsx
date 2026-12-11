import { BrowserWebAuthnAccountDialog } from '../components/browser-pane/page-prompts/browser-webauthn-account-dialog'
import { BrowserExtensionInstallDialog } from '../components/browser-pane/page-prompts/browser-extension-install-dialog'
import { BrowserPagePrompts } from '../components/browser-pane/page-prompts/browser-page-prompts'
import PinnedTabCloseDialog from '../components/terminal-pane/layout/close/PinnedTabCloseDialog'
import WorktreeBaseFallbackDialog from '../components/sidebar/workspace-creation/base-ref-update/WorktreeBaseFallbackDialog'
import AccountSwitchDialog from '../components/provider-accounts/account-switch/AccountSwitchDialog'
import { SpaceWindowStatePublisher } from '../components/workspace-space/SpaceWindowStatePublisher'
import { PlainSshTerminalPanels } from '../components/plain-ssh-terminal/PlainSshTerminalPanels'
import { PluginShotReplayMount } from '../components/plugins/view/PluginShotReplayMount'
import { AddToChatPointMenuHost } from '../components/native-chat/selection-quotes/AddToChatPointMenuHost'

export function AppDeferredConfirmationPrompts(): React.JSX.Element {
  return (
    <>
      <BrowserPagePrompts />
      <AddToChatPointMenuHost />
    </>
  )
}

export function AppDeferredBrowserDialogs(): React.JSX.Element {
  return (
    <>
      <SpaceWindowStatePublisher />
      <BrowserWebAuthnAccountDialog />
      <BrowserExtensionInstallDialog />
    </>
  )
}

export function AppDeferredRootDialogs(): React.JSX.Element {
  return (
    <>
      <PlainSshTerminalPanels />
      <PluginShotReplayMount />
      {/* One account-link confirm at a time, over whatever screen the owner is on. */}
      <WorktreeBaseFallbackDialog />
      <AccountSwitchDialog agent="claude" />
      <AccountSwitchDialog agent="antigravity" />
      <PinnedTabCloseDialog />
    </>
  )
}
