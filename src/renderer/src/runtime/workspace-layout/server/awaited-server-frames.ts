// Workspaces of a paired server whose own layout is still to be drawn: it can bring the tab of a file
// whose unsaved text waits here.

import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { AppState } from '@/store/types'
import { resolveWantedServerStreams } from './server-layout-stream-policy'

type FollowedStream = Record<'awaits' | 'hasNoTabs', (workspaceKey: string) => boolean>

const streams = new Map<string, FollowedStream>()
const listeners = new Set<() => void>()

const notifyChanged = (): void => listeners.forEach((listener) => listener())

/** Follows what one server stream has drawn. `isExpected`: listed, and nothing keeps it on the mirror. */
export function trackAwaitedServerFrames(
  environmentId: string,
  isExpected: (workspaceKey: string) => boolean,
  listsTabs: (workspaceKey: string) => boolean
): {
  noteDrawn: (workspaceKeys: readonly string[]) => void
  noteAnswered: () => void
  noteRefused: () => void
  close: () => void
} {
  let refused = false
  /** Null until the first frame shows. */
  let drawn: Set<string> | null = null
  const awaits = (key: string): boolean =>
    !refused && (!drawn || (!drawn.has(key) && isExpected(key)))
  const stream: FollowedStream = {
    awaits,
    hasNoTabs: (key) => !refused && !awaits(key) && !listsTabs(key)
  }
  streams.set(environmentId, stream)
  return {
    noteDrawn: (keys) => {
      if (!drawn || keys.length > 0) {
        drawn = new Set([...(drawn ?? []), ...keys])
        notifyChanged()
      }
    },
    noteAnswered: notifyChanged,
    noteRefused: () => {
      refused = true
      notifyChanged()
    },
    close: () => {
      if (streams.get(environmentId) === stream) {
        streams.delete(environmentId)
      }
    }
  }
}

export function awaitsServerFrames(
  state: Pick<AppState, 'runtimeEnvironments' | 'runtimeStatusByEnvironmentId'>,
  environmentId: string,
  workspaceKey: string
): boolean {
  const stream = streams.get(environmentId)
  if (stream) {
    return stream.awaits(workspaceKey)
  }
  // The stream opens on the same status change that lets a text be recovered.
  return (
    !isWebClientLocation() &&
    resolveWantedServerStreams(
      state.runtimeEnvironments.filter(({ id }) => id === environmentId),
      state.runtimeStatusByEnvironmentId
    ).has(environmentId)
  )
}

/** The open stream showed what it has of this workspace: no layout at all, or one without tabs. */
export function serverShowsNoTabs(environmentId: string, workspaceKey: string): boolean {
  return streams.get(environmentId)?.hasNoTabs(workspaceKey) === true
}

export function subscribeAwaitedServerFrames(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
