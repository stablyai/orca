import { createDesktopProviderAccounts } from './desktop-provider-accounts'
import { KeybindingService } from '../../keybindings/keybinding-service'
import { getUnavailableKeybindingActionIds } from '../../../shared/keybindings/keybinding-feature-gates'
import { setAgentBrowserUseEnabledResolver } from '../../browser/browser-team-policy'
import { setGiteaApiBaseUrlResolver } from '../../gitea/auth-config'
import { whenBrowserHubLoaded } from '../../browser/hub/browser-hub-loader'
import type { DesktopCore } from '../../core-desktop/desktop-core'
import type { Store } from '../../persistence/loading-store/store'
import { areFloatingWorkspaceShortcutsActive } from '../../../shared/settings/floating-workspace-cohort'
import { createDesktopOrcaAccountService } from '../desktop-orca-account-service'
import { installOrcaServerSignIn } from '../../orca-profiles/orca-server-sign-in-slot'
import { installGoogleConnect } from '../../google/google-connect-slot'
import { setBotToolSignInBrowser } from '../../bots/tool-oauth/bot-tool-sign-in-browser-slot'

export type DesktopAccountServiceDeps = {
  store: Store
  userDataPath: string
  homePath: string
  isQuitting: () => boolean
  openExternal: (url: string) => Promise<void>
}

export async function initializeMainProcessAccountServices(
  core: DesktopCore,
  { store, userDataPath, homePath, isQuitting, openExternal }: DesktopAccountServiceDeps
): Promise<void> {
  if (!core.claudeUsage || !core.codexUsage) {
    throw new Error('Usage stores must be initialized before account services')
  }
  const accounts = createDesktopProviderAccounts(store, isQuitting)
  core.providerAccounts = accounts
  accounts.whenLoaded(({ rateLimits }) => {
    core.rateLimits = rateLimits
  })
  await accounts.initialize(userDataPath)
  core.orcaAccount = createDesktopOrcaAccountService(openExternal)
  const orcaAccount = core.orcaAccount
  // A paired client may sign this host in too (D3); the desktop keeps its own window sign-in.
  installOrcaServerSignIn(async () => {
    const { OrcaServerSignIn } = await import('../../orca-profiles/orca-server-sign-in')
    return new OrcaServerSignIn({ account: orcaAccount })
  })
  installGoogleConnect(async () => {
    const { GoogleConnect } = await import('../../google/google-connect')
    return new GoogleConnect({ openBrowser: openExternal })
  })
  setBotToolSignInBrowser(openExternal)
  const openCodeStore = () => import('../../opencode/accounts/opencode-go-api-key-store')
  await store.migrateLegacyOpenCodeGoApiKey({
    has: async () => (await openCodeStore()).hasOpenCodeGoApiKey(),
    read: async () => (await openCodeStore()).readOpenCodeGoApiKey(),
    save: async (key) => (await openCodeStore()).saveOpenCodeGoApiKey(key)
  })
  core.keybindings = new KeybindingService({
    homePath,
    getLegacyOverrides: () => store.getSettings().keybindings,
    legacyTabSwitchDefaults: store.getSettings().tabSwitchKeybindingSeed === 'legacy',
    legacySearchDefaults:
      (process.platform === 'darwin'
        ? store.getSettings().searchKeybindingSeed
        : store.getSettings().nonMacSearchKeybindingSeed) === 'legacy',
    getFloatingWorkspaceShortcutsActive: () =>
      areFloatingWorkspaceShortcutsActive(store.getSettings()),
    getUnavailableActionIds: () => getUnavailableKeybindingActionIds(store.getSettings())
  })
  // Map first, then the predicate committed with it, so guests never pair a stale map with it.
  whenBrowserHubLoaded(({ browserManager }) =>
    browserManager.setSettingsResolver(() => ({
      keybindings: core.keybindings?.getOverrides(),
      floatingWorkspaceShortcutsActive:
        core.keybindings?.committedFloatingWorkspaceShortcutsActive()
    }))
  )
  setAgentBrowserUseEnabledResolver(() => store.getSettings().agentBrowserUseEnabled !== false)
  setGiteaApiBaseUrlResolver(() => store.getSettings().giteaApiBaseUrl)
}
