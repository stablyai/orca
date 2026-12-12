import { useEffect, useRef, useState } from 'react'
import type {
  RouteCommand,
  RouteReply
} from '../../../../../../shared/remote-runtime/routes/route-commands'
import type { RouteSnapshot } from '../../../../../../shared/remote-runtime/routes/route-preferences'

import {
  getOrcadSshDeployment,
  type PublicKnownRuntimeEnvironment
} from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { useTranslate } from '@/i18n/use-translate'
import { ServerRoutes } from './server-routes'

export type RouteAction = (command: RouteCommand) => Promise<RouteReply>

async function applyRouteAction(
  id: string,
  command: RouteCommand,
  accept: (snapshot: RouteSnapshot) => void
): Promise<RouteReply> {
  const api = window.api.runtimeEnvironments
  if (!api.routes) {
    return { ok: false, problem: 'unsupported' }
  }
  try {
    const reply = await api.routes(id, command)
    if (reply.ok) {
      accept(reply.snapshot)
      return reply
    }
    if (reply.problem === 'conflict') {
      const latest = await api.routes(id, { kind: 'listRoutes' })
      if (latest.ok) {
        accept(latest.snapshot)
      }
    }
    return reply
  } catch {
    return { ok: false, problem: 'unreachable' }
  }
}

export function useServerRoutes(
  environment: PublicKnownRuntimeEnvironment,
  managed: boolean,
  actionBusy: boolean
) {
  const t = useTranslate()
  const { id } = environment
  const enabled =
    !managed &&
    !getOrcadSshDeployment(environment) &&
    !environment.sshAccess &&
    !environment.pendingSshAccessOperation &&
    environment.source !== 'ephemeral-vm'
  const [data, setData] = useState<{ id: string; snapshot: RouteSnapshot }>()
  const [busy, setBusy] = useState(false)
  const sequence = useRef(0)

  useEffect(() => {
    const api = window.api.runtimeEnvironments
    if (!enabled || !api.routes) {
      return
    }
    let disposed = false
    const read = (): void => {
      const current = ++sequence.current
      void api
        .routes?.(id, { kind: 'listRoutes' })
        .then((reply) => {
          if (!disposed && current === sequence.current) {
            setData(reply.ok ? { id, snapshot: reply.snapshot } : undefined)
          }
        })
        .catch(() => {})
    }
    const stop = api.onRoutesChanged?.((changed) => {
      if (changed === id) {
        read()
      }
    })
    read()
    return () => {
      disposed = true
      stop?.()
    }
  }, [id, enabled])

  const run: RouteAction = (command) => {
    setBusy(true)
    return applyRouteAction(id, command, (snapshot) => {
      sequence.current++
      setData({ id, snapshot })
    }).finally(() => setBusy(false))
  }
  const snapshot = enabled && data?.id === id ? data.snapshot : undefined
  const current = snapshot?.activeId ?? snapshot?.pinnedId
  const endpoint =
    snapshot?.routes.find((route) => route.id === current)?.address ??
    snapshot?.routes[0]?.address ??
    environment.endpoints.find((entry) => entry.id === environment.preferredEndpointId)?.endpoint ??
    environment.endpoints[0]?.endpoint ??
    null
  const total = snapshot?.routes.length ?? 0
  return {
    endpoint,
    countText: total > 1 && t('directRoutes.count', '{{total}} addresses', { total }),
    panel: snapshot ? (
      <ServerRoutes snapshot={snapshot} busy={busy || actionBusy} run={run} />
    ) : null
  }
}
