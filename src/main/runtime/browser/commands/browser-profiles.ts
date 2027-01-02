import type { BrowserCookieSourceSitesResult } from '../../../../shared/browser/cookies/browser-cookie-source-sites'
import type { BrowserSourceCookiesResult } from '#shared/browser/cookies/browser-source-cookies'
import type { BrowserCookieRefreshSource } from '../../../../shared/browser/cookies/browser-cookie-refresh'
import type { RuntimeProfileCookieImportParams } from './browser-profile-cookie-import'
import type {
  BrowserDetectProfilesResult,
  BrowserProfileCreateResult,
  BrowserProfileDeleteResult,
  BrowserProfileListResult,
  BrowserTabProfileCloneResult,
  BrowserTabProfileShowResult,
  BrowserTabSetProfileResult,
  BrowserProfileClearDefaultCookiesResult,
  BrowserProfileImportFromBrowserResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { BrowserError } from '../../../browser/browser-error'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { browserSessionRegistry } from '../../../browser/sessions/profiles/browser-session-registry'
import { browserManager } from '../../../browser/guest-lifecycle/manager/browser-manager'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { resolveReadyBrowserTargetWindow } from '../tabs/browser-target-window'
import { waitForTabRegistration } from '../../../browser/guest-lifecycle/browser-tab-registration-wait'
import type {
  BrowserCommandTargetParams,
  RuntimeBrowserCommandHost
} from './browser-command-contracts'
import type { RuntimeBrowserCommandTargets } from './browser-command-targets'
import type { RuntimeBrowserTabCatalog } from '../tabs/browser-tab-catalog'
import type { RuntimeBrowserTabCreation } from '../tabs/browser-tab-creation'
import type { RuntimeBrowserTabClose } from '../tabs/browser-tab-close'
import type { RuntimeBrowserScreencasts } from '../screencast/browser-screencasts'
import type { BrowserClientPageOpeningHost } from '../client-pages/browser-client-page-opening'
import { cloneBrowserTabToProfile } from './browser-tab-profile-clone'
import {
  closeServerPagesInDeletedProfile,
  closeServerPagesOfMissingProfiles
} from './deleted-profile-server-pages'
import type { RuntimeBrowserClientPlacement } from '../../../../shared/browser/client-hosting/runtime-browser-placement'

function requireBrowserProfile(profileId: string): BrowserSessionProfile {
  const profile =
    browserSessionRegistry.getProfile(profileId) ??
    (profileId === 'default' ? browserSessionRegistry.getDefaultProfile() : null)
  if (!profile) {
    throw new BrowserError('invalid_argument', `Browser profile ${profileId} was not found`)
  }
  return profile
}

export class RuntimeBrowserProfiles {
  constructor(
    private readonly host: Pick<
      RuntimeBrowserCommandHost,
      | 'getRuntimeId'
      | 'getAuthoritativeWindowId'
      | 'getAvailableAuthoritativeWindowId'
      | 'ownerWindowKeyForBrowserTarget'
      | 'getOffscreenBrowserBackend'
      | 'serveBrowserTabs'
    > &
      BrowserClientPageOpeningHost,
    private readonly targets: Pick<
      RuntimeBrowserCommandTargets,
      'requireAgentBrowserBridge' | 'resolveBrowserCommandTarget'
    >,
    private readonly catalog: Pick<
      RuntimeBrowserTabCatalog,
      'describeBrowserTab' | 'describeClientHostedBrowserTab' | 'resolveClientHostedBrowserPage'
    >,
    private readonly creation: Pick<RuntimeBrowserTabCreation, 'browserTabCreate'>,
    private readonly pageGuestSwaps: Pick<RuntimeBrowserScreencasts['guestSwaps'], 'replace'>,
    private readonly close: Pick<RuntimeBrowserTabClose, 'browserTabClose'>
  ) {}

  async browserTabSetProfile(
    params: {
      profileId: string
    } & BrowserCommandTargetParams
  ): Promise<BrowserTabSetProfileResult> {
    const profile = requireBrowserProfile(params.profileId)

    // Resolve client pages first: server-local targets cannot resolve folder workspaces/remote guests.
    const clientPage = await this.catalog.resolveClientHostedBrowserPage(params)
    if (clientPage) {
      const { browserPageId } = clientPage
      if (clientPage.browserProfileId === profile.id) {
        return { browserPageId, profileId: profile.id, profileLabel: profile.label }
      }
      const authority = this.host.getBrowserHostLeaseRegistry()
      const publish = (placement: RuntimeBrowserClientPlacement): void => {
        const replaced = this.host
          .getRuntimeBrowserPageRegistry()
          .replaceClientPagePlacement(
            browserPageId,
            clientPage.placement,
            placement,
            undefined,
            profile.id
          )
        this.host.notifyBrowserPageList(replaced)
      }
      // Deleted while the target resolved: the client would rebuild the page in a retired profile.
      requireBrowserProfile(profile.id)
      const placement = await authority.switchClientPageProfile(
        {
          authorityRuntimeId: authority.authorityRuntimeId,
          authorityEpoch: authority.authorityEpoch,
          browserPageId,
          browserHostClientId: clientPage.placement.browserHostClientId,
          browserHostGeneration: clientPage.placement.browserHostGeneration,
          pageHostGeneration: clientPage.placement.pageHostGeneration
        },
        { id: profile.id, label: profile.label, scope: profile.scope },
        // Late success still changed the page after the caller timed out.
        publish
      )
      publish(placement)
      return { browserPageId, profileId: profile.id, profileLabel: profile.label }
    }

    const target = await this.targets.resolveBrowserCommandTarget(params)
    const browserPageId =
      target.browserPageId ??
      this.targets.requireAgentBrowserBridge().getActivePageId(target.worktreeId)
    if (!browserPageId) {
      throw new BrowserError('browser_no_tab', 'No browser tab open in this worktree')
    }

    // No-op switches must not tear down/remount the webview.
    const currentProfileId = browserManager.getSessionProfileIdForTab(browserPageId) ?? 'default'
    if (currentProfileId === profile.id) {
      return { browserPageId, profileId: profile.id, profileLabel: profile.label }
    }

    const offscreen = this.host.getOffscreenBrowserBackend()
    if (offscreen?.ownsTab(browserPageId)) {
      // No pane remounts a server's page; viewers resubscribe once it is rebuilt in the profile.
      // The saved profile follows inside the swap, so overlapping switches save in the order they ran.
      await this.pageGuestSwaps.replace(browserPageId, async () => {
        await offscreen.setTabProfile(browserPageId, profile.id)
        const worktreeId = browserManager.getWorktreeIdForTab(browserPageId)
        if (worktreeId) {
          this.host.serveBrowserTabs?.profileChanged({
            worktreeId,
            pageId: browserPageId,
            profileId: profile.id,
            sessionPartition: profile.partition
          })
          this.host.notifyHeadlessBrowserSessionTabsChanged?.(worktreeId)
        }
      })
      return { browserPageId, profileId: profile.id, profileLabel: profile.label }
    }

    // Deleted while the target resolved: the renderer would remount the page in a retired partition.
    requireBrowserProfile(profile.id)
    const ownerWorktreeId =
      target.worktreeId ?? browserManager.getWorktreeIdForTab(browserPageId) ?? undefined
    const targetWindow = await resolveReadyBrowserTargetWindow(
      this.host,
      { worktreeId: ownerWorktreeId, hostId: target.hostId, browserPageId },
      10_000
    )
    if (targetWindow.remainingMs <= 0) {
      throw new Error('Tab profile update timed out')
    }
    requireBrowserProfile(profile.id)
    const reply = await getRuntimeDesktopSurface().requestRenderer<{
      requestId: string
      error?: string
    }>(targetWindow.windowId, {
      channel: 'browser:requestTabSetProfile',
      replyChannel: 'browser:tabSetProfileReply',
      payload: {
        browserPageId,
        profileId: profile.id,
        sessionPartition: profile.partition
      },
      timeoutMs: targetWindow.remainingMs,
      timeoutMessage: 'Tab profile update timed out'
    })
    if (reply.error) {
      throw new Error(reply.error)
    }

    // Profile changes remount the guest; wait until follow-up commands can use it.
    try {
      await waitForTabRegistration(browserPageId)
    } catch {
      // Hidden worktrees may register only on their next mount.
    }

    return {
      browserPageId,
      profileId: profile.id,
      profileLabel: profile.label
    }
  }

  async browserTabProfileShow(params: {
    page: string
    worktree?: string
  }): Promise<BrowserTabProfileShowResult> {
    // Client pages live in this runtime's page registry, not in its own browser's tab list.
    const clientPage = await this.catalog.resolveClientHostedBrowserPage(params)
    const tab = clientPage
      ? this.catalog.describeClientHostedBrowserTab(clientPage)
      : this.catalog.describeBrowserTab(
          params.page,
          (await this.targets.resolveBrowserCommandTarget(params)).worktreeId
        )
    return {
      browserPageId: tab.browserPageId,
      worktreeId: tab.worktreeId ?? null,
      profileId: tab.profileId ?? null,
      profileLabel: tab.profileLabel ?? null
    }
  }

  async browserTabProfileClone(
    params: {
      profileId: string
    } & BrowserCommandTargetParams
  ): Promise<BrowserTabProfileCloneResult> {
    return cloneBrowserTabToProfile(
      { host: this.host, targets: this.targets, catalog: this.catalog, creation: this.creation },
      params
    )
  }

  async browserProfileList(): Promise<BrowserProfileListResult> {
    return {
      profiles: browserSessionRegistry.listProfiles(),
      defaultProfileId: browserSessionRegistry.getDefaultProfileId(),
      executorRuntimeId: this.host.getRuntimeId()
    }
  }

  browserProfileSetDefault = async (p: { profileId: string | null }) =>
    (await import('./browser-profile-cookie-import')).setDefaultRuntimeBrowserProfile(p.profileId)

  async browserProfileCreate(params: {
    label: string
    scope: 'isolated' | 'imported'
  }): Promise<BrowserProfileCreateResult> {
    return {
      profile: await browserSessionRegistry.createProfile(params.scope, params.label)
    }
  }

  async browserProfileDelete(params: { profileId: string }): Promise<BrowserProfileDeleteResult> {
    const deleted = await browserSessionRegistry.deleteProfile(params.profileId)
    if (deleted) {
      await closeServerPagesInDeletedProfile(
        this.host,
        this.close,
        this.pageGuestSwaps,
        params.profileId
      )
    }
    return { deleted, profileId: params.profileId }
  }

  /** Startup: saved server tabs of an already-deleted profile close. */
  async browserCloseServerPagesOfMissingProfiles(): Promise<void> {
    await closeServerPagesOfMissingProfiles(this.host, this.close, this.pageGuestSwaps)
  }

  async browserProfileDetectBrowsers(): Promise<BrowserDetectProfilesResult> {
    const det = await import('../../../browser/cookies/sources/installed-browser-detection')
    return {
      // Expose display metadata only; retain paths/keychain identifiers on the server.
      browsers: (await det.detectInstalledBrowsers()).map((browser) => ({
        family: browser.family,
        label: browser.label,
        profiles: browser.profiles,
        selectedProfile: browser.selectedProfile
      }))
    }
  }

  async browserProfileListSourceSites(params: {
    browserFamily: string
    browserProfile?: string
  }): Promise<BrowserCookieSourceSitesResult> {
    const { listCookieImportSourceSitesInWorker } =
      await import('../../../browser/cookies/sources/source-sites/browser-cookie-source-sites-client')
    return listCookieImportSourceSitesInWorker(params)
  }

  /** This host's own browser, for the jar a paired desktop keeps for this host's pages. */
  async browserProfileReadSourceCookies(params: {
    browserFamily: string
    browserProfile?: string
    sites?: string[]
  }): Promise<BrowserSourceCookiesResult> {
    return (
      await import('../../../browser/cookies/sources/read-source-browser-cookies')
    ).readSourceBrowserCookies(params)
  }

  /** A host's own profile jar: what it can refresh from, for paired clients' Settings. */
  async browserProfileCookieRefreshSource(params: {
    profileId: string
  }): Promise<{ source: BrowserCookieRefreshSource | null }> {
    const { browserCookieRefreshSource } =
      await import('../../../browser/cookies/refresh/browser-cookie-refresh-targets')
    return { source: (await browserCookieRefreshSource({ profileId: params.profileId })) ?? null }
  }

  async browserProfileRefreshCookies(params: {
    profileId: string
    includeChanged?: boolean
    browserPageId?: string
    agentApproval?: true
  }): Promise<BrowserProfileImportFromBrowserResult> {
    return (await import('./browser-profile-cookie-import')).refreshCookiesInRuntimeProfile(
      params,
      this.host.getRuntimeId()
    )
  }

  async browserProfileImportFromBrowser(
    params: RuntimeProfileCookieImportParams
  ): Promise<BrowserProfileImportFromBrowserResult> {
    return (await import('./browser-profile-cookie-import')).importCookiesIntoRuntimeProfile(
      params,
      this.host.getRuntimeId()
    )
  }

  async browserProfileClearGoogleCookies(params: { profileId: string; executorRuntimeId: string }) {
    return (
      await import('../../../browser/cookies/browser-google-cookie-clear')
    ).clearGoogleCookiesForRuntimeProfile(params, this.host.getRuntimeId())
  }

  async browserProfileClearDefaultCookies(): Promise<BrowserProfileClearDefaultCookiesResult> {
    return { cleared: await browserSessionRegistry.clearProfileSessionCookies('default') }
  }

  async browserProfileClearCookies(params: { profileId: string; executorRuntimeId: string }) {
    return (
      await import('../../../browser/cookies/browser-profile-cookie-clear')
    ).clearCookiesForRuntimeProfile(params, this.host.getRuntimeId())
  }
}
