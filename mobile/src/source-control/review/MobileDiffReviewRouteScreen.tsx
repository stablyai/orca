import { useCallback, useMemo } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { MobileDiffReviewScreenView } from './diff-screen/MobileDiffReviewScreenView'
import { firstReviewParam } from './diff-state/mobile-diff-review-screen-model'
import {
  normalizeReviewAreaParam,
  scopeForTargetArea
} from './diff-state/mobile-diff-review-positioning'
import { useMobileDiffReviewController } from './use-mobile-diff-review-controller'
import { useForceReconnect } from '../../transport/connection/host-client-hooks'
import { useWorkspaceClient } from '../../worktree/execution-hosts/use-workspace-client'
import { useHostConnectionInputs } from '../../transport/connection/client-context-connection-metrics'
import { useHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { BRIDGE_OPEN_INTENT_ROUTE_PARAM } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import { useWorkspaceRouteHandoff } from '../../navigation/workspace-route-handoff'
import { useRouteOpenIntent } from '../../navigation/use-route-open-intent'
import { gitStatusOpenKey } from '../changes/mobile-git-status-query'
import { reviewDiffOpenKey } from './diff-loading/mobile-diff-review-open-intent'
import { commitReviewOpenKey } from './diff-loading/mobile-diff-review-commit-loader'

// Keep the screen importable by the page: native route modules mount the shell.
export function MobileDiffReviewRouteScreen() {
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    worktreeId?: string | string[]
    name?: string | string[]
    file?: string | string[]
    area?: string | string[]
    commit?: string | string[]
    line?: string | string[]
  }>()
  const hostId = firstReviewParam(params.hostId)
  const worktreeId = firstReviewParam(params.worktreeId)
  const name = firstReviewParam(params.name)
  const initialFile = firstReviewParam(params.file)
  const initialArea = normalizeReviewAreaParam(firstReviewParam(params.area))
  const initialFilter = initialArea ? scopeForTargetArea(initialArea) : 'all'
  const commitOid = firstReviewParam(params.commit) || null
  const lineParam = Number.parseInt(firstReviewParam(params.line), 10)
  // A commit review reads no status, so it notes its commit read; either way the first diff is the tap's.
  useRouteOpenIntent([
    commitOid ? commitReviewOpenKey(worktreeId, commitOid) : gitStatusOpenKey(worktreeId),
    reviewDiffOpenKey(worktreeId)
  ])
  const initialLine = Number.isInteger(lineParam) && lineParam > 0 ? lineParam : null
  const initialTarget = useMemo(
    () => (initialFile && initialArea ? { filePath: initialFile, area: initialArea } : null),
    [initialArea, initialFile]
  )
  // Hand session replacement to native because this page does not render that route.
  const router = useWorkspaceRouteHandoff()
  const { client, state: connState } = useWorkspaceClient(hostId)
  const forceReconnect = useForceReconnect()
  const hostConnection = useHostConnectionInputs(hostId)

  const openSession = useCallback(() => {
    const query = new URLSearchParams({
      ...(name ? { name } : {}),
      [BRIDGE_OPEN_INTENT_ROUTE_PARAM]: '1'
    })
    router.replace(
      `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(worktreeId)}?${query}`
    )
  }, [hostId, name, router, worktreeId])

  const { hostCapabilities, statusPending, statusReadable } = useHostProtocolGates()
  const controller = useMobileDiffReviewController({
    client,
    connState,
    hostCapabilities,
    hostStatusPending: statusPending,
    hostStatusReadable: statusReadable,
    hostId,
    worktreeId,
    name,
    initialFilter,
    initialTarget,
    commitOid,
    initialLine,
    onOpenSession: openSession,
    onReconnect: forceReconnect
  })

  return (
    <MobileDiffReviewScreenView
      controller={controller}
      hostConnection={hostConnection}
      onBack={() => router.back()}
    />
  )
}
