import {
  shouldPreserveTerminalScrollbackBuffers,
  type RepoConnection
} from '../../../../../../shared/workspace-session/workspace-session-terminal-buffers'

/** Serializes a mounted tab's scrollback, one pane per task; the result stores it client-locally. */
export type OrdinaryParkCapture = (signal: AbortSignal) => Promise<() => void>

export const ordinaryParkCaptures = new Map<string, OrdinaryParkCapture>()

type CaptureEpisode = {
  aborter: AbortController
  attempted: WeakSet<OrdinaryParkCapture>
  running: boolean
  stores: (() => void)[]
}

/** Captures ordinary parks outside the effect that decided them. A 'pending' key must stay mounted: its panes hold the only client copy of remote scrollback (docs/agents-md-refs/ssh-execution-boundary.md). */
export class OrdinaryParkCaptureEpisodes {
  private readonly episodes = new Map<string, CaptureEpisode>()

  constructor(private readonly onSettled: (key: string, othersRunning: boolean) => void) {}

  /** Drops episodes that left the park set, so a snapshot older than a reveal is never stored or reused. */
  retain(parkedKeys: ReadonlySet<string>): void {
    for (const [key, episode] of this.episodes) {
      if (!parkedKeys.has(key)) {
        episode.aborter.abort()
        this.episodes.delete(key)
      }
    }
  }

  /** Stores a settled capture before returning, so call it right before the unmount commits. 'partial' means some tab had nothing mounted to capture, so the caller may ask again later. */
  advance(request: {
    key: string
    worktreeId: string
    tabIds: readonly string[]
    repos: readonly RepoConnection[]
  }): 'pending' | 'partial' | 'complete' {
    // Local capture is disabled here; replacing its layout would only erase stored buffers such as exited setup output.
    if (!shouldPreserveTerminalScrollbackBuffers(request.worktreeId, request.repos)) {
      return 'complete'
    }
    let episode = this.episodes.get(request.key)
    if (!episode) {
      episode = {
        aborter: new AbortController(),
        attempted: new WeakSet(),
        running: false,
        stores: []
      }
      this.episodes.set(request.key, episode)
    }
    if (episode.running) {
      return 'pending'
    }
    const { attempted } = episode
    const mounted = request.tabIds.flatMap((tabId) => ordinaryParkCaptures.get(tabId) ?? [])
    const remaining = mounted.filter((capture) => !attempted.has(capture))
    if (remaining.length > 0) {
      void this.run(request.key, episode, remaining)
      return 'pending'
    }
    for (const store of episode.stores.splice(0)) {
      try {
        store()
      } catch {
        // Buffer capture is optional recovery evidence; parking must still commit.
      }
    }
    // Stored captures need no abort; their listeners would retain disposed terminals while parked.
    episode.aborter.abort()
    episode.aborter = new AbortController()
    return mounted.length === request.tabIds.length ? 'complete' : 'partial'
  }

  private async run(
    key: string,
    episode: CaptureEpisode,
    captures: readonly OrdinaryParkCapture[]
  ): Promise<void> {
    const { signal } = episode.aborter
    episode.running = true
    for (const capture of captures) {
      episode.attempted.add(capture)
      try {
        episode.stores.push(await capture(signal))
      } catch {
        // Buffer capture is optional recovery evidence; parking must still commit.
      }
      if (signal.aborted) {
        return
      }
    }
    episode.running = false
    this.onSettled(
      key,
      [...this.episodes.values()].some((other) => other.running)
    )
  }
}
