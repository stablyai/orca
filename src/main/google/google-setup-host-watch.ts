// What a Google setup run needs from the host that runs its agent, desktop or server: the key taken
// as its download lands and client-page text withheld, wherever the page's browser runs. Each host
// installs this once with its own browser adapter (in-process Electron or out-of-process engine).
import { googleSetupAwaitsKey, type GoogleSetupRun } from '#shared/google/google-setup-run'
import { createBotLookupIndex } from '../../shared/bots/core/bot-lookup-index'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setPageTextWithheld } from '../browser/agent-browser/agent-browser-withheld-page-text'
import type { StandingDownloadClaimResolver } from '../browser/guest-lifecycle/manager/downloads/browser-download-claims'
import { setClientDownloadClaimant } from '../runtime/browser/downloads/client-download-claims'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { resolveGoogleConnect } from './google-connect-slot'
import {
  couldBeGoogleSetupKey,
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
      /** True when this desktop is executing a browser command on behalf of a remote host. */
      isRemoteHostedPage?: (browserPageId?: string) => boolean
      /** Orca's own folder for a key while it's imported; never a workspace. */
      keyStagingDir: string
    }
  | {
      getWorktreeIdForTab(browserPageId: string): string | undefined
      /** Subscribes to out-of-process engine tab changes so Downloads watches tear down and re-arm. */
      onTabsChanged?: (listener: () => void) => () => void
      /** Where this host's out-of-process browser engine (orcad sidecar/Chromium) saves downloads. */
      engineDownloadsDir: () => string
    }

/** Installs the watches; the returned function removes them. */
export function installGoogleSetupHostWatch(
  runtime: OrcaRuntimeService,
  browser?: GoogleSetupHostBrowser
): () => void {
  const bots = createBotLookupIndex(() => runtime.parts.bots.records.list())
  const botWorkspace = (botId: string): string | null => {
    const bot = bots.byId(botId)
    return bot ? folderWorkspaceKey(bot.folderWorkspaceId) : null
  }
  const deps: GoogleSetupKeyDownloadDeps = {
    runs: (view) => googleSetupRuns().list(view),
    saved: (id) => googleSetupRuns().withSavedKeyRun(id, (run) => run),
    botWorkspace,
    importKey: async (text, beginImport, run) => {
      const connect = await resolveGoogleConnect()
      if (!connect) {
        throw new Error("Google isn't available on this computer.")
      }
      return googleSetupRuns().withSavedKeyRun(run.botId, async (saved) => {
        if (!saved || !beginImport()) {
          return false
        }
        await connect.importClient(text)
        return true
      })
    },
    keyArrived: async ({ botId, id }) => {
      const { answerGoogleSetupCard } =
        await import('../runtime/rpc/methods/bots/google-setup/google-setup')
      return answerGoogleSetupCard(runtime, botId, 'owner', 'step', ['done', 'client'], id)
    },
    keyRefused: async ({ botId, id }, reason) => {
      const { recordGoogleSetupKeyMissed } =
        await import('../runtime/rpc/methods/bots/google-setup/google-setup')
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
    const runs = googleSetupRuns()
    const alreadyLoaded = runs.isLoaded()
    stopEngineDownloadWatch = watchGoogleSetupEngineDownloads(
      deps,
      {
        downloadsDir: browser.engineDownloadsDir,
        workspaceOfPage: workspaceOfPage!,
        onTabsChanged: browser.onTabsChanged
      },
      {
        onChange: (listener) => runs.onChange(listener, 'on-load'),
        onForget: (listener) => runs.onForget(listener),
        isLoaded: () => runs.isLoaded(),
        syncOnInstall: alreadyLoaded
      }
    )
    if (!alreadyLoaded && runtime.parts.bots.records.list().length > 0) {
      // Load saved runs off the startup path; onChange replays them once ready or after recovery.
      void runs
        .load()
        .catch((error) => console.warn('[bots] could not preload Google setup', error))
    }
  }
  setClientDownloadClaimant(googleSetupClientDownloadClaimant(deps), (start) => {
    const runs = googleSetupRuns()
    if (runs.isLoaded() || !couldBeGoogleSetupKey(start)) {
      return undefined
    }
    // Capture the persisted owners before a queued Start over can claim the same tab.
    const owner = (run: GoogleSetupRun) =>
      run.browserPageId === start.browserPageId && googleSetupAwaitsKey(run)
    const initial = new Set<string>()
    const dispose = runs.onChange((run) => {
      if (owner(run)) {
        initial.add(run.id)
      }
    }, 'load-only')
    return {
      load: runs.tryLoad,
      current: () => {
        const now = new Set(
          runs
            .list('with-pending')
            .filter(owner)
            .map((run) => run.id)
        )
        return now.size === initial.size && [...now].every((id) => initial.has(id))
      },
      dispose
    }
  })
  setOwnBrowserPageWorkspace(workspaceOfPage)
  // Keeps Google's OAuth client page out of click effects on in-process and out-of-process tabs.
  const pageRuns = (scope: 'all' | 'active') =>
    scope === 'active'
      ? googleSetupRuns().listActive('with-pending')
      : googleSetupRuns().list('with-pending')
  const isRemoteHostedPage =
    browser && 'isRemoteHostedPage' in browser ? browser.isRemoteHostedPage : undefined
  const withheldOptions = {
    botWorkspace: deps.botWorkspace,
    workspaceOfPage: workspaceOfPage ?? undefined,
    isLoaded: () => googleSetupRuns().isLoaded(),
    unsupportedPages: () => googleSetupRuns().unsupportedPages(),
    load: () => googleSetupRuns().tryLoad(),
    isRemoteHostedPage
  }
  setPageTextWithheld((page) => googleSetupWithholdsPageText(pageRuns, page, withheldOptions))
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
