import type { RuntimeBrowserCommands } from '../../runtime/browser/commands/browser-commands'
import type { RuntimeBrowserCommandHost } from '../../runtime/browser/commands/browser-command-contracts'
import { browserTabCreateClientPageStartsActive } from '../../runtime/browser/tabs/browser-tab-create-publication'
import {
  createBrowserClientPage,
  createBrowserPageOnPairedHost,
  DEFAULT_BROWSER_PROFILE_ID,
  hasPairedPageHost
} from '../../runtime/browser/client-pages/browser-client-page-opening'
import {
  hasSharedBrowserAudience,
  opensOnPairedDesktop,
  pairedDesktopTabMismatch
} from '../../runtime/browser/client-pages/server-agent-tab-placement'
import { yieldClientPageSelection } from '../../runtime/browser/client-pages/browser-client-page-queries'
import { hiddenEngineTabRefusal } from './orcad-hidden-engine-refusal'
import { orcadBrowserProfileId } from './orcad-client-page-profiles'

export async function createOrcadClientTab(
  host: RuntimeBrowserCommandHost,
  [params, caller]: Parameters<RuntimeBrowserCommands['browserTabCreate']>,
  forward: (args: unknown[], name?: string) => unknown,
  engineAvailable: () => boolean,
  engineCanStream: () => boolean,
  requireCreatedPage: (value: unknown) => { browserPageId: string },
  getEngineDefaultProfileId?: () => Promise<string | null>
): Promise<unknown> {
  if (params?.placement?.kind === 'client') {
    const placement = params.placement
    const worktree = params.worktree
      ? await host.resolveBrowserWorkspace(params.worktree)
      : undefined
    return createBrowserClientPage(
      host,
      { ...params, placement },
      { worktree, browserProfileId: orcadBrowserProfileId(params.profileId), caller }
    )
  }
  const hasEngine = engineAvailable()
  const streamableEngine = hasEngine && engineCanStream()
  const createOnEngine = async (): Promise<unknown> => {
    const created = await forward([params, caller])
    if (
      hasEngine &&
      browserTabCreateClientPageStartsActive(params?.activate) &&
      host.getRuntimeBrowserPageRegistry().pagesOf().length > 0
    ) {
      await yieldClientPageSelection(host, params?.worktree)
    }
    return created
  }
  // Unstreamable engine tabs reach no client: this host's own agents get one only by asking (--headless).
  const isAgentDefaultCreate = !(
    params?.placement ||
    caller?.pairedDeviceId ||
    caller?.opensPageLink
  )
  const refuseEngine = hasEngine && !streamableEngine && isAgentDefaultCreate
  const engineOr = (mismatch: string | null): (() => Promise<unknown>) =>
    refuseEngine ? () => Promise.reject(hiddenEngineTabRefusal(host, mismatch)) : createOnEngine
  const mismatch = pairedDesktopTabMismatch(params)
  // Agent tabs without a workspace cannot appear in any workspace's tab strip unless --headless is explicit.
  if (hasEngine && !params?.worktree && isAgentDefaultCreate) {
    throw hiddenEngineTabRefusal(host, mismatch)
  }
  const profileId =
    params?.profileId ??
    (hasEngine ? ((await getEngineDefaultProfileId?.()) ?? undefined) : undefined)
  if (hasEngine && profileId && profileId !== DEFAULT_BROWSER_PROFILE_ID) {
    const profileMismatch = `Browser profile ${profileId} exists only in this host's own browser.`
    // An explicit --profile must not silently open a server tab even when the engine can stream.
    if (isAgentDefaultCreate && params?.profileId) {
      throw hiddenEngineTabRefusal(host, profileMismatch)
    }
    return engineOr(profileMismatch)()
  }
  // An older desktop can't be asked, but one already hosting here can still take the tab in private workspaces.
  const asked = opensOnPairedDesktop(host, params, caller, hasEngine)
  const hasExistingPairedHost =
    hasEngine && isAgentDefaultCreate && mismatch === null && hasPairedPageHost(host)
  if (asked || hasExistingPairedHost) {
    // Resolved at most once: the audience check and paired creation share the row.
    let workspace: ReturnType<typeof host.resolveBrowserWorkspace> | undefined
    if (streamableEngine) {
      const readWorkspace = () =>
        params?.worktree ? (workspace ??= host.resolveBrowserWorkspace(params.worktree)) : undefined
      if (await hasSharedBrowserAudience(host, readWorkspace, caller?.signal)) {
        return createOnEngine()
      }
    }
    const fallback = engineOr(null)
    return createBrowserPageOnPairedHost(
      host,
      params ?? {},
      orcadBrowserProfileId(params?.profileId),
      hasEngine && (asked || streamableEngine)
        ? async () => requireCreatedPage(await fallback())
        : undefined,
      caller?.signal,
      workspace
    )
  }
  return engineOr(mismatch)()
}
