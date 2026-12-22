// What a Google setup run needs from the host that runs its agent, desktop or server: the key taken
// as its download lands and client-page text withheld, wherever the page's browser runs. Each host
// installs this once with its own browser adapter (in-process Electron or out-of-process engine).
import { googleSetupAwaitsKey } from '../../shared/google/google-setup-run'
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
import { watchGoogleSetupEngineDownloads } from './google-setup-engine-key-watch'
import { setOwnBrowserPageWorkspace } from './google-setup-page-binding'
import { googleSetupRuns } from './google-setup-runs'

export type GoogleSetupHostBrowser =
  | {
      /** This host's own browser (a desktop window or an offscreen one) saves its downloads here. */
      setStandingDownloadClaim(resolver: StandingDownloadClaimResolver | null): void
      getWorktreeIdForTab(browserPageId: string): string | undefined
      /** Orca's own folder for a key while it's imported; never a workspace. */
      keyStagingDir: string
    }
  | {
      getWorktreeIdForTab(browserPageId: string): string | undefined
      /** Where this host's out-of-process browser engine (orcad sidecar/Chromium) saves downloads. */
      engineDownloadsDir: () => string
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
    canClaim: (run) => {
      const current = googleSetupRuns().get(run.botId)
      return (
        current?.id === run.id &&
        current.browserPageId === run.browserPageId &&
        current.projectId === run.projectId &&
        googleSetupAwaitsKey(current)
      )
    },
    importKey: async (text, live, run) => {
      const connect = await resolveGoogleConnect()
      if (!connect) {
        throw new Error("Google isn't available on this computer.")
      }
      // A failed Stop rolls back before this wait rejects. Recheck both views before importing.
      const runs = googleSetupRuns()
      await runs.load(run.botId).catch(() => undefined)
      const current = runs.get(run.botId)
      if (!live() || current?.id !== run.id || !googleSetupAwaitsKey(current)) {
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
  const workspaceOfPage = browser ? (id: string) => browser.getWorktreeIdForTab(id) ?? null : null
  let stopEngineDownloadWatch: (() => void) | null = null
  if (browser && 'setStandingDownloadClaim' in browser) {
    browser.setStandingDownloadClaim(
      googleSetupKeyDownloadClaim(deps, {
        stagingDir: browser.keyStagingDir,
        workspaceOfPage: workspaceOfPage!
      })
    )
  } else if (browser) {
    stopEngineDownloadWatch = watchGoogleSetupEngineDownloads(
      deps,
      { downloadsDir: browser.engineDownloadsDir, workspaceOfPage: workspaceOfPage! },
      {
        onChange: (listener) => googleSetupRuns().onChange(listener),
        onForget: (listener) => googleSetupRuns().onForget(listener)
      }
    )
  }
  setClientDownloadClaimant(googleSetupClientDownloadClaimant(deps))
  setOwnBrowserPageWorkspace(workspaceOfPage)
  // Keeps Google's OAuth client page out of click effects on in-process and out-of-process tabs.
  const pageRuns = () => googleSetupRuns().list('with-pending')
  setPageTextWithheld((page) => googleSetupWithholdsPageText(pageRuns, page, deps.botWorkspace))
  return () => {
    if (browser && 'setStandingDownloadClaim' in browser) {
      browser.setStandingDownloadClaim(null)
    }
    stopEngineDownloadWatch?.()
    setClientDownloadClaimant(null)
    setOwnBrowserPageWorkspace(null)
    setPageTextWithheld(null)
  }
}
