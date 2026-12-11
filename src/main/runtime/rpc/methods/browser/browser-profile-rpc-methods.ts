import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import { isBrowserEngineSidecarLaunch } from '../../callers/browser-engine-sidecar-launch'
import { ProfileCreate } from '../../../../../shared/rpc-contract/browser/browser-identity-params'
import {
  ProfileDelete,
  ProfileClearCookies,
  ProfileClearGoogleCookies,
  ProfileImportFromBrowser,
  ProfileImportSitesFromBrowser,
  ProfileListSourceSites,
  ProfileCookieRefreshSource,
  ProfileRefreshCookies,
  TabProfileClone,
  TabSetProfile,
  TabShow
} from '../../../../../shared/rpc-contract/browser/browser-params'

/** Clearing a profile's cookies signs the person out everywhere; only their own click in Settings may. */
export function refuseAgentCookieClear(context: Pick<RpcContext, 'caller'>): void {
  // An orcad's browser engine hears only from that orcad, which refused agents before forwarding.
  if (isAgentRpcCaller(context.caller) && !isBrowserEngineSidecarLaunch()) {
    throw new InvalidArgumentError(
      "Agents can't clear a browser profile's cookies. Clear them from Settings › Browser in Orca."
    )
  }
}

/** Reading another browser's sign-ins stays a person's action until agents get their own approval. */
function refuseAgentCookieImport(context: Pick<RpcContext, 'caller'>): void {
  if (isAgentRpcCaller(context.caller) && !isBrowserEngineSidecarLaunch()) {
    throw new InvalidArgumentError(
      "Agents can't import cookies from another browser. Import them from the browser's ⋯ menu in Orca."
    )
  }
}

export const BROWSER_PROFILE_METHODS = [
  defineLayoutWriteMethod({
    name: 'browser.tabSetProfile',
    permission: 'workspace',
    share: 'not-shared',
    params: TabSetProfile,
    handler: async (params, { runtime }) => runtime.browserTabSetProfile(params)
  }),
  defineMethod({
    name: 'browser.tabProfileShow',
    permission: 'workspace',
    share: 'not-shared',
    params: TabShow,
    handler: async (params, { runtime }) => runtime.browserTabProfileShow(params)
  }),
  defineLayoutWriteMethod({
    name: 'browser.tabProfileClone',
    permission: 'workspace',
    share: 'not-shared',
    params: TabProfileClone,
    handler: async (params, { runtime }) => runtime.browserTabProfileClone(params)
  }),
  defineMethod({
    name: 'browser.profileList',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => runtime.browserProfileList()
  }),
  defineMethod({
    name: 'browser.profileCreate',
    permission: 'workspace',
    share: 'not-shared',
    params: ProfileCreate,
    handler: async (params, { runtime }) => runtime.browserProfileCreate(params)
  }),
  defineLayoutWriteMethod({
    name: 'browser.profileDelete',
    permission: 'workspace',
    share: 'not-shared',
    params: ProfileDelete,
    handler: async (params, { runtime }) => runtime.browserProfileDelete(params)
  }),
  defineMethod({
    name: 'browser.profileDetectBrowsers',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => runtime.browserProfileDetectBrowsers()
  }),
  defineMethod({
    name: 'browser.profileImportFromBrowser',
    permission: 'workspace',
    share: 'not-shared',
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
    params: ProfileImportSitesFromBrowser,
    handler: async (params, context) => {
      refuseAgentCookieImport(context)
      return context.runtime.browserProfileImportFromBrowser(params)
    }
  }),
  defineMethod({
    name: 'browser.profileListSourceSites',
    permission: 'workspace',
    share: 'not-shared',
    params: ProfileListSourceSites,
    handler: async (params, context) => {
      refuseAgentCookieImport(context)
      return context.runtime.browserProfileListSourceSites(params)
    }
  }),
  defineMethod({
    name: 'browser.profileCookieRefreshSource',
    permission: 'workspace',
    share: 'not-shared',
    params: ProfileCookieRefreshSource,
    handler: async (params, { runtime }) => runtime.browserProfileCookieRefreshSource(params)
  }),
  defineMethod({
    name: 'browser.profileRefreshCookies',
    permission: 'workspace',
    share: 'not-shared',
    params: ProfileRefreshCookies,
    handler: async (params, context) => {
      refuseAgentCookieImport(context)
      return context.runtime.browserProfileRefreshCookies(params)
    }
  }),
  defineMethod({
    name: 'browser.profileClearGoogleCookies',
    permission: 'workspace',
    share: 'not-shared',
    params: ProfileClearGoogleCookies,
    handler: async (params, { runtime }) => runtime.browserProfileClearGoogleCookies(params)
  }),
  defineMethod({
    name: 'browser.profileClearDefaultCookies',
    permission: 'workspace',
    share: 'not-shared',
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
    params: ProfileClearCookies,
    handler: async (params, context) => {
      refuseAgentCookieClear(context)
      return context.runtime.browserProfileClearCookies(params)
    }
  })
]
