// What a Google setup run needs from the host that runs its agent, desktop or server: the key taken
// as its download starts, wherever the page's browser runs. Each host installs this once; its own
// browser, if any, is the only adapter.
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setPageTextWithheld } from '../browser/agent-browser/agent-browser-withheld-page-text'
import type { StandingDownloadClaimResolver } from '../browser/guest-lifecycle/manager/downloads/browser-manager-download-creation'
import { setClientDownloadClaimant } from '../runtime/browser/downloads/client-download-claims'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { resolveGoogleConnect } from './google-connect-slot'
import {
  googleSetupClientDownloadClaimant,
  googleSetupKeyDownloadClaim,
  googleSetupWithholdsPageText,
  type GoogleSetupKeyDownloadDeps
} from './google-setup-key-download'
import { setOwnBrowserPageWorkspace } from './google-setup-page-binding'
import { googleSetupRuns } from './google-setup-runs'

export type GoogleSetupHostBrowser = {
  /** This host's own browser (a desktop window or an offscreen one) saves its downloads here. */
  setStandingDownloadClaim(resolver: StandingDownloadClaimResolver | null): void
  getWorktreeIdForTab(browserPageId: string): string | undefined
  /** Orca's own folder for a key while it's imported; never a workspace. */
  keyStagingDir: string
}

/** Installs the watches; the returned function removes them. */
export function installGoogleSetupHostWatch(
  runtime: OrcaRuntimeService,
  browser?: GoogleSetupHostBrowser
): () => void {
  const botWorkspace = (botId: string): string | null => {
    const bot = runtime.bots.list().find((entry) => entry.id === botId)
    return bot ? folderWorkspaceKey(bot.folderWorkspaceId) : null
  }
  const deps: GoogleSetupKeyDownloadDeps = {
    runs: () => googleSetupRuns().list(),
    botWorkspace,
    importKey: async (text, live) => {
      const connect = await resolveGoogleConnect()
      if (!connect) {
        throw new Error("Google isn't available on this computer.")
      }
      if (!live()) {
        return false
      }
      await connect.importClient(text)
      return true
    },
    keyArrived: async ({ botId, id }) => {
      const { answerGoogleSetupCard } = await import('../runtime/rpc/methods/bots-google-setup')
      return answerGoogleSetupCard(runtime, botId, 'owner', 'step', ['done', 'client'], id)
    },
    keyRefused: async ({ botId, id }, reason) => {
      const { recordGoogleSetupKeyMissed } =
        await import('../runtime/rpc/methods/bots-google-setup')
      return recordGoogleSetupKeyMissed(runtime, botId, id, reason)
    }
  }
  browser?.setStandingDownloadClaim(
    googleSetupKeyDownloadClaim(deps, {
      stagingDir: browser.keyStagingDir,
      workspaceOfPage: (id) => browser.getWorktreeIdForTab(id) ?? null
    })
  )
  setClientDownloadClaimant(googleSetupClientDownloadClaimant(deps))
  setOwnBrowserPageWorkspace(browser ? (id) => browser.getWorktreeIdForTab(id) ?? null : null)
  // This host's own browser keeps Google's client page out of click effects.
  setPageTextWithheld((page) => googleSetupWithholdsPageText(deps.runs, page))
  return () => {
    browser?.setStandingDownloadClaim(null)
    setClientDownloadClaimant(null)
    setOwnBrowserPageWorkspace(null)
    setPageTextWithheld(null)
  }
}
