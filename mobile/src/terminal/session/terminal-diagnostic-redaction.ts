const ROUTE_SEGMENT_KIND_MAP: Readonly<Record<string, string>> = {
  session: 'session',
  group: 'group',
  bots: 'bots',
  files: 'files-preview',
  preview: 'files-preview',
  settings: 'settings',
  onboarding: 'onboarding'
}

/** Redacts runtime IDs (sessionId, buildId, handle, worktreeId) to a bounded 8-char suffix without leaking full tokens. */
export function redactMobileDiagnosticId(value: string | null | undefined): string | null {
  if (!value) {
    return null
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return null
  }
  return trimmed.length <= 8 ? trimmed : trimmed.slice(-8)
}

/** Masks a route pathname or routeScope into a coarse route kind, stripping host IDs, file paths, and query secrets. */
export function maskMobileDiagnosticRouteKind(routeOrScope: string | null | undefined): string {
  if (!routeOrScope) {
    return 'none'
  }
  if (routeOrScope.includes('\0')) {
    return 'session'
  }
  const withoutQuery = routeOrScope.split(/[?#]/, 1)[0] ?? ''
  const segments = withoutQuery
    .split('/')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
  if (segments.length === 0) {
    return 'home'
  }
  for (const segment of segments) {
    const mapped = ROUTE_SEGMENT_KIND_MAP[segment]
    if (mapped) {
      return mapped
    }
  }
  if (segments[0] === 'h' && segments.length <= 2) {
    return 'host'
  }
  return 'other'
}

export type DiagnosticTab = {
  readonly id: string
  readonly type: string
  readonly isActive: boolean
  readonly terminal?: string | null
}

export type DiagnosticTabsSnapshot = {
  readonly publicationEpoch?: string
  readonly snapshotVersion: number
  readonly tabs: readonly DiagnosticTab[]
}

export function buildTabsDiagnosticPayload(
  snapshot: DiagnosticTabsSnapshot,
  activeTab: DiagnosticTab | null,
  activeHandle: string | null,
  extra: Readonly<Record<string, string | number | boolean | null | undefined>> = {}
) {
  return {
    publication: redactMobileDiagnosticId(snapshot.publicationEpoch),
    snapshotVersion: snapshot.snapshotVersion,
    tabCount: snapshot.tabs.length,
    terminalTabCount: snapshot.tabs.filter((tab) => tab.type === 'terminal').length,
    pendingTerminalCount: snapshot.tabs.filter(
      (tab) => tab.type === 'terminal' && typeof tab.terminal !== 'string'
    ).length,
    activeTab: redactMobileDiagnosticId(activeTab?.id),
    activeType: activeTab?.type ?? null,
    activeHandle: redactMobileDiagnosticId(activeHandle),
    ...extra
  }
}
