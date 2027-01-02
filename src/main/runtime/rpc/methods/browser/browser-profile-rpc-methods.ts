import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { isAgentRpcCaller, isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import { isPairedElectronDesktop } from '../../callers/paired-electron-desktop'
import { isBrowserEngineSidecarLaunch } from '../../callers/browser-engine-sidecar-launch'
import {
  MAX_AGENT_COOKIE_IMPORT_SITES,
  parseCookieImportSites
} from '#shared/browser/cookies/cookie-import-sites'
import { ProfileCreate } from '#shared/rpc-contract/browser/browser-identity-params'
import {
  ProfileDelete,
  ProfileSetDefault,
  ProfileClearCookies,
  ProfileClearGoogleCookies,
  ProfileImportFromBrowser,
  ProfileImportSitesFromBrowser,
  ProfileListSourceSites,
  ProfileReadSourceCookies,
  ProfileCookieRefreshSource,
  ProfileRefreshCookies,
  TabProfileClone,
  TabSetProfile,
  TabShow
} from '#shared/rpc-contract/browser/browser-params'

/** Clearing a profile's cookies signs the person out everywhere; only their own click in Settings may. */
function refuseAgentCookieClear(context: Pick<RpcContext, 'caller'>): void {
  // An orcad's browser engine hears only from that orcad, which refused agents before forwarding.
  if (isAgentRpcCaller(context.caller) && !isBrowserEngineSidecarLaunch()) {
    throw new InvalidArgumentError(
      "Agents can't clear a browser profile's cookies. Clear them from Settings › Browser in Orca."
    )
  }
}

/** Reading another browser's sign-ins stays a person's action unless scoped with page approval. */
function refuseAgentCookieImport(
  context: Pick<RpcContext, 'caller'>,
  message = `Agents must pass --domain (up to ${MAX_AGENT_COOKIE_IMPORT_SITES} sites) to import cookies.`
): void {
  if ((!context.caller || isAgentRpcCaller(context.caller)) && !isBrowserEngineSidecarLaunch()) {
    throw new InvalidArgumentError(message)
  }
}

/** The reply holds another browser's sign-ins, so only the app on the person's own paired computer gets it. */
function refuseSourceCookieRead(
  context: Pick<RpcContext, 'caller' | 'plugin'> & Parameters<typeof isPairedElectronDesktop>[0]
): void {
  if (isBrowserEngineSidecarLaunch()) {
    return
  }
  if (!isPersonRpcCaller(context) || !isPairedElectronDesktop(context)) {
    throw new InvalidArgumentError(
      "Only the Orca app on a paired computer can copy this computer's browser cookies."
    )
  }
}

function requiresAgentCookieApproval(
  context: Pick<RpcContext, 'caller'>,
  sidecarFlag: true | undefined
): boolean {
  // Outside the sidecar, require approval unless caller is a non-agent transport; inside, orcad flags it.
  return isBrowserEngineSidecarLaunch()
    ? sidecarFlag === true
    : !context.caller || isAgentRpcCaller(context.caller)
}

export const BROWSER_PROFILE_METHODS = [
  defineLayoutWriteMethod({
    name: 'browser.tabSetProfile',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: TabSetProfile,
    handler: async (params, { runtime }) => runtime.browserTabSetProfile(params)
  }),
  defineMethod({
    name: 'browser.tabProfileShow',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: TabShow,
    handler: async (params, { runtime }) => runtime.browserTabProfileShow(params)
  }),
  defineLayoutWriteMethod({
    name: 'browser.tabProfileClone',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'ownOrShownHostPage' } },
    params: TabProfileClone,
    handler: async (params, { runtime }) => runtime.browserTabProfileClone(params)
  }),
  defineMethod({
    name: 'browser.profileList',
    permission: 'workspace',
    share: 'not-shared',
    // Read-only list so the phone can name a tab's profile and offer the host's profiles for a new tab.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => runtime.browserProfileList()
  }),
  defineMethod({
    name: 'browser.profileCreate',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProfileCreate,
    handler: async (params, { runtime }) => runtime.browserProfileCreate(params)
  }),
  defineLayoutWriteMethod({
    name: 'browser.profileDelete',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProfileDelete,
    handler: async (params, { runtime }) => runtime.browserProfileDelete(params)
  }),
  defineMethod({
    name: 'browser.profileSetDefault',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProfileSetDefault,
    handler: async (params, { runtime }) => runtime.browserProfileSetDefault(params)
  }),
  defineMethod({
    name: 'browser.profileDetectBrowsers',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => runtime.browserProfileDetectBrowsers()
  }),
  defineMethod({
    name: 'browser.profileImportFromBrowser',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProfileImportFromBrowser,
    handler: async (params, context) => {
      refuseAgentCookieImport(context)
      return context.runtime.browserProfileImportFromBrowser(params)
    }
  }),
  defineMethod({
    name: 'browser.profileImportSitesFromBrowser',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProfileImportSitesFromBrowser,
    handler: async (params, context) => {
      const agentApproval = requiresAgentCookieApproval(context, params.agentApproval)
      if (agentApproval) {
        const parsed = parseCookieImportSites(params.sites)
        if (!parsed.ok) {
          throw new InvalidArgumentError(parsed.reason)
        }
        if ((parsed.sites?.length ?? 0) > MAX_AGENT_COOKIE_IMPORT_SITES) {
          throw new InvalidArgumentError(
            `Agents can import at most ${MAX_AGENT_COOKIE_IMPORT_SITES} sites at once.`
          )
        }
      }
      return context.runtime.browserProfileImportFromBrowser({
        ...params,
        ...(agentApproval ? { agentApproval: true as const } : { agentApproval: undefined })
      })
    }
  }),
  defineMethod({
    name: 'browser.profileListSourceSites',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProfileListSourceSites,
    handler: async (params, context) => {
      refuseAgentCookieImport(context, "Agents can't list another browser's sites.")
      return context.runtime.browserProfileListSourceSites(params)
    }
  }),
  defineMethod({
    name: 'browser.profileReadSourceCookies',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProfileReadSourceCookies,
    handler: async (params, context) => {
      refuseSourceCookieRead(context)
      return context.runtime.parts.browser.edgeCommands
        .getBrowserCommands()
        .browserProfileReadSourceCookies(params)
    }
  }),
  defineMethod({
    name: 'browser.profileCookieRefreshSource',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProfileCookieRefreshSource,
    handler: async (params, { runtime }) => runtime.browserProfileCookieRefreshSource(params)
  }),
  defineMethod({
    name: 'browser.profileRefreshCookies',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProfileRefreshCookies,
    handler: async (params, context) => {
      const agentApproval = requiresAgentCookieApproval(context, params.agentApproval)
      return context.runtime.browserProfileRefreshCookies({
        ...params,
        ...(agentApproval ? { agentApproval: true as const } : { agentApproval: undefined })
      })
    }
  }),
  defineMethod({
    name: 'browser.profileClearGoogleCookies',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProfileClearGoogleCookies,
    handler: async (params, context) => {
      refuseAgentCookieClear(context)
      return context.runtime.browserProfileClearGoogleCookies(params)
    }
  }),
  defineMethod({
    name: 'browser.profileClearDefaultCookies',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, context) => {
      refuseAgentCookieClear(context)
      return context.runtime.browserProfileClearDefaultCookies()
    }
  }),
  defineMethod({
    name: 'browser.profileClearCookies',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProfileClearCookies,
    handler: async (params, context) => {
      refuseAgentCookieClear(context)
      return context.runtime.browserProfileClearCookies(params)
    }
  })
]
