import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { hasRecentUserGestureFor } from '@/runtime/rpc/calls/runtime-rpc-background-read'
import { useAppStore } from '@/store/index'
import {
  readRuntimeStatuses,
  runtimeHostStatusEntry
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { parseDocPreviewUrl } from '../../../../../shared/document-preview/doc-preview-scheme'
import { isConnectedRuntimeHostState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { runtimeHostContactForEntry } from '../../../../../shared/remote-runtime/host-status/runtime-host-contact'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  buildDocPreviewGrantRequestFromOwner,
  docPreviewGrantRequestKey
} from './doc-preview-grants'

type HostReadiness = 'live' | 'connecting' | 'other'

export const selectHostReadiness = (entry: RuntimeEnvironmentStatus | undefined): HostReadiness => {
  const c = runtimeHostContactForEntry(entry)
  return c.verdict === 'live'
    ? 'live'
    : c.verdict === 'unverifiable' &&
        (c.reason === 'checking' || c.reason === 'transport-connecting')
      ? 'connecting'
      : 'other'
}

export const isStartupSettled = (s: {
  startupWorktreeRefreshCompleted: boolean
  runtimeEnvironmentCatalogSettled: boolean
  runtimeEnvironmentCatalogHydrated: boolean
}): boolean =>
  s.startupWorktreeRefreshCompleted &&
  (s.runtimeEnvironmentCatalogSettled || s.runtimeEnvironmentCatalogHydrated)

export function shouldWaitForHost(
  hasReq: boolean,
  envId: string | null,
  settled: boolean,
  readiness: HostReadiness,
  manual: boolean
): boolean {
  if (!hasReq) {
    return !settled || readiness === 'connecting'
  }
  if (manual || !envId || readiness === 'live') {
    return false
  }
  return (
    (readiness === 'connecting' || (!settled && !parseRelayedWslHostEnvironmentId(envId))) &&
    !hasRecentUserGestureFor(envId)
  )
}

export const isHostLive = (envId: string): boolean =>
  isConnectedRuntimeHostState(
    runtimeHostConnectionStateForEntry(runtimeHostStatusEntry(readRuntimeStatuses(), envId))
  ) || useAppStore.getState().wslHostStatuses?.[envId]?.state === 'ready'

export const readGrantRequest = (
  wt: string,
  file: string,
  root: string | null,
  env: string | null
) => {
  const s = useAppStore.getState()
  const req = buildDocPreviewGrantRequestFromOwner(
    wt,
    file,
    root ?? s.getKnownWorktreeById(wt)?.path ?? null,
    env ?? runtimeEnvironmentIdOrLocalUnlessTwin(s, wt)
  )
  return { grantRequest: req, grantRequestKey: req ? docPreviewGrantRequestKey(req) : null }
}

export const isEntryDocPreviewUrl = (navigatedUrl: string, entryUrl: string): boolean => {
  const target = parseDocPreviewUrl(navigatedUrl)
  const entry = parseDocPreviewUrl(entryUrl)
  if (target && entry) {
    return target.grantId === entry.grantId && target.relativePath === entry.relativePath
  }
  try {
    const a = new URL(navigatedUrl)
    const b = new URL(entryUrl)
    return a.origin === b.origin && a.pathname === b.pathname
  } catch {
    return navigatedUrl === entryUrl
  }
}
