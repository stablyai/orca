import { defineMethod } from '../../core'
import { BrowserIdentitySet } from '#shared/rpc-contract/browser/browser-identity-params'
import {
  getBrowserIdentityModeStatus,
  isBrowserIdentityModeStoreInitialized,
  setBrowserIdentityMode
} from '../../../../browser/identity/mode/browser-identity-mode-store'
import { clientHostedPagesSettingsNote } from '../../../browser/client-pages/client-hosted-pages-settings-note'
import { BrowserError } from '../../../../browser/browser-error'
import {
  runtimeBrowserEngineIdentity,
  type RuntimeBrowserIdentity
} from '../../../browser/installation/runtime-browser-commands-factory'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

const localIdentity: RuntimeBrowserIdentity = {
  get: async () => getBrowserIdentityModeStatus(),
  set: setBrowserIdentityMode
}

export function hostIdentity(): RuntimeBrowserIdentity {
  if (isBrowserIdentityModeStoreInitialized()) {
    return localIdentity
  }
  const engine = runtimeBrowserEngineIdentity()
  if (!engine) {
    throw new BrowserError(
      'browser_identity_unavailable',
      "This host's browser has no identity setting."
    )
  }
  return engine
}

// Process identity has no BrowserTarget and does not drive pages, so keep it separate from browser-core.
export const BROWSER_IDENTITY_METHODS = [
  defineMethod({
    name: 'browser.identity.get',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }): Promise<RpcResultByMethod['browser.identity.get']> => ({
      ...(await hostIdentity().get()),
      ...clientHostedPagesSettingsNote(runtime, 'identity')
    })
  }),
  defineMethod({
    name: 'browser.identity.set',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BrowserIdentitySet,
    handler: async (
      { mode, reset },
      { runtime }
    ): Promise<RpcResultByMethod['browser.identity.set']> => {
      const result = await hostIdentity().set(mode, { reset })
      return result.ok
        ? { ...result, ...clientHostedPagesSettingsNote(runtime, 'identity') }
        : result
    }
  })
] as const
