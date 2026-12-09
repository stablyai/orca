import { useMemo, useState } from 'react'
import type {
  MobileFilePreviewRouteParams,
  MobileFilePreviewRouteState
} from './mobile-file-preview-route'
import type { MobileFilePreviewSource } from './mobile-file-preview-request'

export function workspaceFilePreviewDocumentKey(
  route: MobileFilePreviewRouteState,
  executionHost: string | null | undefined
): string {
  const key = route.ok
    ? [
        route.params.hostId,
        executionHost,
        sourceKeyForPreview(previewSourceFromRoute(route.params))
      ]
    : ['invalid', route.message]
  return JSON.stringify(key)
}

export function useSeededPreviewRouteSource(params: MobileFilePreviewRouteParams | null) {
  const routePreviewSource = useMemo(
    () => (params ? previewSourceFromRoute(params) : null),
    [params]
  )
  const [previewSource, setPreviewSource] = useState(routePreviewSource)
  const previewSourceKey = useMemo(() => sourceKeyForPreview(previewSource), [previewSource])
  const routePreviewSourceKey = useMemo(
    () => sourceKeyForPreview(routePreviewSource),
    [routePreviewSource]
  )
  const routePreviewSeedKey = useMemo(
    () => routeSeedKeyForPreview(routePreviewSource),
    [routePreviewSource]
  )
  // Re-seed from the route during render only when semantic route identity changes so fresh route param objects never clobber refreshed grants.
  const [seededRouteKey, setSeededRouteKey] = useState(routePreviewSeedKey)
  if (seededRouteKey !== routePreviewSeedKey) {
    setSeededRouteKey(routePreviewSeedKey)
    setPreviewSource(routePreviewSource)
  }
  return {
    previewSource,
    setPreviewSource,
    previewSourceKey,
    routePreviewSourceKey,
    routePreviewSeedKey
  }
}

export function previewSourceFromRoute(
  params: MobileFilePreviewRouteParams
): MobileFilePreviewSource | null {
  if (params.source === 'terminalArtifact') {
    if (!params.absolutePath || !params.grantId) {
      return null
    }
    return {
      source: 'terminalArtifact',
      worktreeId: params.worktreeId,
      absolutePath: params.absolutePath,
      grantId: params.grantId,
      ...(params.terminal ? { terminalHandle: params.terminal } : {}),
      ...(params.pathText ? { pathText: params.pathText } : {}),
      ...(params.cwd ? { cwd: params.cwd } : {}),
      ...(params.nativeChatTab && params.nativeChatSession
        ? {
            nativeChatContext: {
              tabId: params.nativeChatTab,
              sessionId: params.nativeChatSession
            }
          }
        : {}),
      ...((params.nativeChatTab && params.nativeChatSession) || params.readOnly === '1'
        ? { readOnly: true as const }
        : {})
    }
  }
  if (!params.relativePath) {
    return null
  }
  return { source: 'worktree', worktreeId: params.worktreeId, relativePath: params.relativePath }
}

export function sourceKeyForPreview(source: MobileFilePreviewSource | null): string | null {
  if (!source) {
    return null
  }
  if (source.source !== 'terminalArtifact') {
    return JSON.stringify(['worktree', source.worktreeId, source.relativePath])
  }
  const key = ['terminal', source.worktreeId, source.absolutePath, source.terminalHandle ?? '']
  if (source.nativeChatContext) {
    key.push(source.nativeChatContext.tabId, source.nativeChatContext.sessionId)
  }
  return JSON.stringify(key)
}

/** Semantic route seed identity so fresh route param objects for the same route do not clobber refreshed grants. */
export function routeSeedKeyForPreview(source: MobileFilePreviewSource | null): string | null {
  const sourceKey = sourceKeyForPreview(source)
  if (!source || !sourceKey) {
    return null
  }
  if (source.source !== 'terminalArtifact') {
    return sourceKey
  }
  return JSON.stringify([
    sourceKey,
    source.grantId,
    source.readOnly === true ? '1' : '0',
    source.cwd ?? '',
    source.pathText ?? ''
  ])
}
