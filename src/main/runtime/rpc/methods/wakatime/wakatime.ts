import { defineMethod, defineStreamingMethod } from '../../core'
import {
  WakaTimeActivityEventParam,
  WakaTimeSetApiKeyParams,
  WakaTimeSetOAuthTokenParams,
  WakaTimeSyncOpenProjectsParams,
  WakaTimeUnsubscribeStatusParams
} from '../../../../../shared/rpc-contract/wakatime/wakatime-params'
import { wakatimeService } from '../../../../wakatime/wakatime-service'

let wakatimeSubscriptionSeq = 0

export const WAKATIME_METHODS = [
  defineMethod({
    name: 'wakatime.getStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: () => wakatimeService.getStatus()
  }),
  defineMethod({
    name: 'wakatime.recordActivity',
    permission: 'workspace',
    share: 'not-shared',
    params: WakaTimeActivityEventParam,
    handler: (params) => {
      wakatimeService.recordActivity(params)
      if (params.isAiActivity) {
        wakatimeService.notifyAiActivity(params.project, params.projectFolder)
      }
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'wakatime.syncOpenProjects',
    permission: 'workspace',
    share: 'not-shared',
    params: WakaTimeSyncOpenProjectsParams,
    handler: (params, { runtime, connectionId }) => {
      const sourceKey = connectionId ? `rpc:${connectionId}` : 'rpc:inproc'
      if (connectionId) {
        runtime.registerSubscriptionCleanup(
          `wakatime-relay-${connectionId}`,
          () => wakatimeService.removeOpenProjectsSource(sourceKey),
          connectionId
        )
      }
      wakatimeService.syncOpenProjects(params.projects, sourceKey)
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'wakatime.flush',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: () => wakatimeService.flush()
  }),
  defineMethod({
    name: 'wakatime.togglePause',
    permission: 'settings-write',
    share: 'not-shared',
    params: null,
    handler: () => wakatimeService.togglePause()
  }),
  defineMethod({
    name: 'wakatime.setApiKey',
    permission: 'settings-write',
    share: 'not-shared',
    params: WakaTimeSetApiKeyParams,
    handler: (params) => wakatimeService.setApiKey(params.apiKey)
  }),
  defineMethod({
    name: 'wakatime.clearApiKey',
    permission: 'settings-write',
    share: 'not-shared',
    params: null,
    handler: () => wakatimeService.clearApiKey()
  }),
  defineMethod({
    name: 'wakatime.setOAuthToken',
    permission: 'settings-write',
    share: 'not-shared',
    params: WakaTimeSetOAuthTokenParams,
    handler: (params) => wakatimeService.setOAuthToken(params.token)
  }),
  defineMethod({
    name: 'wakatime.clearOAuthToken',
    permission: 'settings-write',
    share: 'not-shared',
    params: null,
    handler: () => wakatimeService.clearOAuthToken()
  }),
  defineMethod({
    name: 'wakatime.installCli',
    permission: 'settings-write',
    share: 'not-shared',
    params: null,
    handler: () => wakatimeService.installCli()
  }),
  defineMethod({
    name: 'wakatime.refreshToday',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => {
      await wakatimeService.refreshToday(true)
      return wakatimeService.getStatus()
    }
  }),
  defineMethod({
    name: 'wakatime.healthCheck',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: () => wakatimeService.runHealthCheck()
  }),
  defineStreamingMethod({
    name: 'wakatime.subscribeStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime, connectionId }, emit) => {
      await new Promise<void>((resolve) => {
        const unsubscribe = wakatimeService.subscribeStatus((snapshot) => {
          emit({ type: 'status', snapshot })
        })
        const seq = ++wakatimeSubscriptionSeq
        const subscriptionId = `wakatime-${connectionId ?? 'inproc'}-${seq}`
        runtime.registerSubscriptionCleanup(
          subscriptionId,
          () => {
            unsubscribe()
            emit({ type: 'end' })
            resolve()
          },
          connectionId
        )
        emit({ type: 'ready', subscriptionId, snapshot: wakatimeService.getStatus() })
      })
    }
  }),
  defineMethod({
    name: 'wakatime.unsubscribeStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: WakaTimeUnsubscribeStatusParams,
    handler: (params, { runtime }) => {
      runtime.cleanupSubscription(params.subscriptionId)
      return { unsubscribed: true as const }
    }
  })
]
