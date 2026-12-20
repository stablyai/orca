import { useEffect, useRef, useState } from 'react'
import { Platform } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { OrcaWatchConnectivity } from '../../modules/orca-watch-connectivity/src'
import { mobileSessionRouteTarget } from '../session/mobile-session-route'
import { loadHostCatalog } from '../host-catalog/host-store'
import type { ConnectionState } from '../transport/connection/connection-state'
import { useAllHostClients } from '../transport/connection/use-all-host-clients'
import { useOpenNotificationRoute } from '../notifications/navigation/use-open-notification-route'
import { deriveHostFingerprint } from '../notifications/payload-identity/push-host-fingerprint'
import { watchUsagePaceSchema, type WatchHost } from './watch-contract'
import { watchGatewayEnabled } from './watch-gateway-availability'
import { setWatchPromptResponseHandler } from './watch-prompt-actions'
import { startWatchGateway, type WatchLiveHost } from './watch-gateway-live'

function watchConnection(state: ConnectionState): WatchHost['connection'] {
  if (state === 'connected') {
    return 'connected'
  }
  if (state === 'disconnected' || state === 'auth-failed') {
    return 'offline'
  }
  return 'connecting'
}

function plainSnapshot(snapshot: unknown): Record<string, unknown> {
  const parsed: unknown = JSON.parse(JSON.stringify(snapshot))
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? Object.fromEntries(Object.entries(parsed))
    : {}
}

export function WatchGatewayHost() {
  const openNotificationRoute = useOpenNotificationRoute()
  const openRouteRef = useRef(openNotificationRoute)
  const usagePace = useRef<ReturnType<typeof watchUsagePaceSchema.parse> | undefined>(undefined)
  openRouteRef.current = openNotificationRoute
  const enabled = watchGatewayEnabled(Platform.OS, OrcaWatchConnectivity)
  const [catalog, setCatalog] = useState<Array<{ id: string; name: string; fingerprint?: string }>>(
    []
  )
  const [catalogLoaded, setCatalogLoaded] = useState(false)
  const clients = useAllHostClients(enabled ? catalog.map((host) => host.id) : [])
  const gatewayRef = useRef<ReturnType<typeof startWatchGateway> | null>(null)
  const catalogRef = useRef(catalog)
  const catalogLoadedRef = useRef(catalogLoaded)
  const clientsRef = useRef(clients)
  catalogRef.current = catalog
  catalogLoadedRef.current = catalogLoaded
  clientsRef.current = clients

  function linkedHosts(): WatchLiveHost[] {
    const clientsById = new Map(clientsRef.current.map((entry) => [entry.hostId, entry]))
    return catalogRef.current.map((host) => {
      const entry = clientsById.get(host.id)
      return entry
        ? {
            hostId: host.id,
            name: host.name,
            fingerprint: host.fingerprint,
            connection: watchConnection(entry.state),
            client: entry.client
          }
        : {
            hostId: host.id,
            name: host.name,
            fingerprint: host.fingerprint,
            connection: 'offline'
          }
    })
  }

  useEffect(() => {
    if (!enabled) {
      return
    }
    let stopped = false
    let startedLoad = 0
    let appliedLoad = 0
    const load = () => {
      const loadId = ++startedLoad
      void AsyncStorage.getItem('orca:usagePaceColorThresholds')
        .then((raw) => {
          if (!stopped) {
            usagePace.current =
              raw === null ? undefined : watchUsagePaceSchema.safeParse(JSON.parse(raw)).data
          }
        })
        .catch(() => {})
      void loadHostCatalog()
        .then((hosts) => {
          if (stopped || loadId < appliedLoad) {
            return
          }
          appliedLoad = loadId
          setCatalog(
            hosts.map((host) => ({
              id: host.id,
              name: host.personalName?.trim() || host.name.trim() || host.id,
              fingerprint: deriveHostFingerprint(host.publicKeyB64) ?? undefined
            }))
          )
          setCatalogLoaded(true)
        })
        .catch(() => {
          if (!stopped) {
            setCatalogLoaded(true)
          }
        })
    }
    load()
    const timer = setInterval(load, 30_000)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) {
      return
    }
    const native = OrcaWatchConnectivity
    const gateway = startWatchGateway({
      push(snapshot) {
        native?.updateContext(
          plainSnapshot({
            ...snapshot,
            ...(usagePace.current ? { usagePace: usagePace.current } : {})
          })
        )
      },
      sendReply(replyToken, reply) {
        const usage = reply.ok && reply.snapshot && usagePace.current
        native?.sendReply(
          replyToken,
          plainSnapshot(
            usage && reply.ok && reply.snapshot
              ? { ...reply, snapshot: { ...reply.snapshot, usagePace: usage } }
              : reply
          )
        )
      },
      subscribeCommands(onCommand) {
        if (!native) {
          return () => {}
        }
        const subscription = native.addListener('onCommand', onCommand)
        native.start()
        return () => subscription.remove()
      },
      openSession(target) {
        openRouteRef.current({
          hostId: target.hostId,
          sessionTarget: target.workspaceId
            ? mobileSessionRouteTarget({
                hostId: target.hostId,
                worktreeId: target.workspaceId,
                ...(target.paneKey ? { paneKey: target.paneKey } : {}),
                ...(target.kind === 'item' ? { botItem: target.id } : {})
              })
            : null
        })
      }
    })
    gatewayRef.current = gateway
    if (catalogLoadedRef.current) {
      gateway.setHosts(linkedHosts())
    }
    const stopActions = setWatchPromptResponseHandler((response) => {
      gateway.handleNotification(response)
    })
    return () => {
      stopActions()
      gateway.stop()
      gatewayRef.current = null
    }
  }, [enabled])

  useEffect(() => {
    if (!catalogLoaded) {
      return
    }
    gatewayRef.current?.setHosts(linkedHosts())
  }, [catalog, catalogLoaded, clients])

  return null
}
