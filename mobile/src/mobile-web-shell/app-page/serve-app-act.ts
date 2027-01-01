import * as Linking from 'expo-linking'
import type { QueryClient } from '@tanstack/react-query'
import { endHomeTabRequest } from '../../navigation/home-tab-request'
import { takeThreadPutAside } from '../../agents/threads/put-aside-notices'
import { crashApp, crashNativeCode } from '../../diagnostics/crash/crash-test-parts'
import { appUpdateChecker } from '../../app-update/app-update-runtime'
import { retryPendingHostCredentialCleanup } from '../../host-catalog/host-store'
import {
  isMobileUiLanguagePreference,
  setMobileUiLanguagePreference
} from '../../i18n/ui-language-preference'
import { setMobileAppearancePreference } from '../../theme/mobile-appearance'
import { removeHostAndCloseClient } from '../../host-catalog/host-removal-lifecycle'
import type { HostStackRouteTarget } from '../../navigation/host-stack-navigation'
import { recordHomeTab } from '../../navigation/restore/launch-place-session'
import { cleanPastedPairingCode } from '#shared/remote-runtime/pairing/pasted-pairing-code'
import { extractPairingCodeFromUrl } from '../../pairing/pairing'
import { dismissSentWorkspace } from '../../new-workspace/sent/sent-workspaces'
import type { RpcClientContextValue } from '../../transport/connection/rpc-client-context-contract'
import {
  appActParamsSchema,
  type BridgeAppActResult,
  type BridgeAppComputer
} from '../bridge/app-page/bridge-app-page'
import { processDeviceStore } from '../../device-store/device-store'
import { serveDeviceStoreVerb } from '../native-capabilities/device-store-verb-server'
import { isSpeechAction, serveSpeechAct } from './serve-speech-act'
import { isNotificationAction, serveNotificationAct } from './serve-notification-act'

/** Serves the app page's own verb. A failure rejects, which the page reads as "couldn't". */
export async function serveAppAct(
  params: unknown,
  app: {
    connections: RpcClientContextValue
    queryClient: QueryClient
    /** The list as it is now; null when it could not be read. */
    rereadComputers: () => Promise<BridgeAppComputer[] | null>
    /** Asks the user before pairing: a page must never pair this phone by itself. */
    openPairing: (code: string) => void
    /** Paired, and one a person sees; a page acts on no other. */
    isPaired: (hostId: string) => boolean
    /** Not one of the account's, which stays listed. */
    isRemovable: (hostId: string) => boolean
    renewComputer: (hostId: string) => Promise<boolean>
    /** Drawn behind the page in view, so the tab it opened with is not the one the user is on. */
    isWaiting: () => boolean
    keepLaunchPicture: () => void
    filled: () => void
    openComputerScreen: (
      hostId: string,
      target: HostStackRouteTarget,
      inHostDocument: boolean
    ) => void
  }
): Promise<BridgeAppActResult> {
  const act = appActParamsSchema.parse(params)
  if (isNotificationAction(act)) {
    return serveNotificationAct(act, app.connections)
  }
  if (isSpeechAction(act)) {
    return serveSpeechAct(act)
  }
  if ('hostId' in act && !app.isPaired(act.hostId)) {
    return { done: false }
  }
  switch (act.action) {
    case 'reconnect':
      await app.connections.forceReconnect(act.hostId)
      return { done: true }
    case 'disconnect':
      app.connections.disconnectHostClient(act.hostId)
      return { done: true }
    case 'remove':
      if (!app.isRemovable(act.hostId)) {
        return { done: false }
      }
      await removeHostAndCloseClient(act.hostId, app.connections.forgetHostClient, app.queryClient)
      await app.rereadComputers()
      return { done: true }
    case 'renew-computer':
      return { done: await app.renewComputer(act.hostId) }
    case 'read-stored-rows':
      if (act.keys.length === 0) {
        return { done: true, value: { values: [], deferred: [] } }
      }
      return {
        done: true,
        value: await serveDeviceStoreVerb(processDeviceStore(), act.hostId, {
          action: 'read',
          table: 'cache',
          keys: act.keys
        })
      }
    case 'reread-computers':
      return { done: true, value: await app.rereadComputers() }
    case 'pair-with-code': {
      const cleaned = cleanPastedPairingCode(act.code)
      app.openPairing(extractPairingCodeFromUrl(cleaned) ?? cleaned)
      return { done: true }
    }
    case 'set-appearance':
      await setMobileAppearancePreference(act.value)
      return { done: true }
    case 'set-language':
      if (!isMobileUiLanguagePreference(act.value)) {
        return { done: false }
      }
      await setMobileUiLanguagePreference(act.value)
      return { done: true }
    case 'retry-credential-cleanup': {
      const left = await retryPendingHostCredentialCleanup()
      return { done: true, value: left }
    }
    case 'back-from-edge-only':
      return { done: true }
    case 'keep-launch-picture':
      app.keepLaunchPicture()
      return { done: true }
    case 'home-filled':
      app.filled()
      return { done: true }
    case 'open-computer-screen':
      app.openComputerScreen(
        act.hostId,
        { name: act.name, params: { ...act.params, hostId: act.hostId } },
        act.inHostDocument
      )
      return { done: true }
    case 'home-tab':
      if (app.isWaiting()) {
        return { done: false }
      }
      // A page from before `home-tab-shown` says only this, once the user picks a tab in it.
      endHomeTabRequest()
      recordHomeTab(act.tab)
      return { done: true }
    case 'open-update': {
      const { available } = appUpdateChecker.getSnapshot()
      if (available === null || (act.version ?? available.version) !== available.version) {
        return { done: false }
      }
      return {
        done: await Linking.openURL(available.url).then(
          () => true,
          () => false
        )
      }
    }
    case 'check-update':
      return { done: true, value: await appUpdateChecker.checkNow() }
    case 'put-aside-shown':
      return { done: takeThreadPutAside(act) }
    case 'home-tab-shown':
      endHomeTabRequest(act.at)
      return { done: true }
    case 'dismiss-sent-workspace':
      dismissSentWorkspace(act.id)
      return { done: true }
    case 'crash-test':
      if (act.part === 'app') {
        crashApp()
      } else {
        crashNativeCode?.()
      }
      return { done: act.part === 'app' || crashNativeCode !== null }
    case 'dismiss-update':
      appUpdateChecker.dismiss(act.version)
      return { done: true }
  }
}
