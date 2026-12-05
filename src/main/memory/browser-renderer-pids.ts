export type WebContentsProcessInfo<TSession = unknown> = {
  session: TSession
  getOSProcessId(): number
  isDestroyed?(): boolean
  mainFrame?: {
    framesInSubtree?: readonly { osProcessId?: number }[]
  } | null
}

function addPositivePid(target: Set<number>, pid: number | undefined): void {
  if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
    target.add(pid)
  }
}

function addWebContentsPids<TSession>(
  target: Set<number>,
  wc: WebContentsProcessInfo<TSession>
): void {
  addPositivePid(target, wc.getOSProcessId())
  for (const frame of wc.mainFrame?.framesInSubtree ?? []) {
    addPositivePid(target, frame.osProcessId)
  }
}

/**
 * Collects OS PIDs of Chromium renderers belonging exclusively to embedded browser sessions
 * (local/remote/SSH browser tabs, offscreen serve pages, browser popups, and extension pages/popouts).
 *
 * Non-browser surfaces (Orca main/popout windows, plugin frames, doc previews, native-chat embeds)
 * run in non-browser sessions; any PID hosting one stays attributed to Orca so UI windows are never
 * misclassified. Note: MV3 extension service workers do not expose an OS PID in Electron's public API.
 */
export function collectBrowserRendererPids<TSession>(
  contentsList: Iterable<WebContentsProcessInfo<TSession>>,
  isBrowserSession: (session: TSession) => boolean
): Set<number> {
  const browserPids = new Set<number>()
  const orcaUiPids = new Set<number>()
  const sessionCache = new Map<TSession, boolean>()

  const classifySession = (candidate: TSession): boolean => {
    const cached = sessionCache.get(candidate)
    if (cached !== undefined) {
      return cached
    }
    let result = false
    try {
      result = isBrowserSession(candidate)
    } catch {
      result = false
    }
    sessionCache.set(candidate, result)
    return result
  }

  for (const wc of contentsList) {
    try {
      if (wc.isDestroyed?.()) {
        continue
      }
      const target = classifySession(wc.session) ? browserPids : orcaUiPids
      addWebContentsPids(target, wc)
    } catch {
      // Skip WebContents torn down concurrently while snapshotting.
    }
  }

  for (const pid of orcaUiPids) {
    browserPids.delete(pid)
  }
  return browserPids
}
