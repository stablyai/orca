// Tests check every records frame against a fresh projection and freeze partition reads; development logs structural frame mismatches, while release builds do neither.

import { logLayoutFrameModelErrors } from './workspace-layout-frame-model-check'
import { captureShownForOracle, verifyLayoutStreamState } from './partition-reload-oracle'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutRecordsFrame } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'

export type LayoutFrameObservation = {
  frame: WorkspaceLayoutRecordsFrame
  /** Subscriber state before the frame. */
  before: ReadonlyMap<string, PublishedWorkspaceLayout>
  /** Fresh projection of all workspaces. */
  fresh: () => ReadonlyMap<string, PublishedWorkspaceLayout>
  /** Only live titles changed: no Store write, so no projection to check. */
  titlesOnly: boolean
}

export type LayoutFrameObserver = (observation: LayoutFrameObservation) => void

let observer: LayoutFrameObserver | null = null

const OBSERVE_LAYOUT_STREAM =
  import.meta.env.MODE === 'development' ||
  import.meta.env.MODE === 'e2e' ||
  import.meta.env.MODE === 'test'

// Compile-time MODE folds this out of packaged builds; a user's shell NODE_ENV must never enable it.
const DEV_BUILD_CHECK: LayoutFrameObserver | null =
  import.meta.env.MODE === 'development' ? logLayoutFrameModelErrors : null

export function observeWorkspaceLayoutFrames(next: LayoutFrameObserver | null): void {
  if (OBSERVE_LAYOUT_STREAM) {
    observer = next
  }
}

export function workspaceLayoutFrameObserver(): LayoutFrameObserver | null {
  return OBSERVE_LAYOUT_STREAM ? (observer ?? DEV_BUILD_CHECK) : null
}

let partitionReadObserver: ((loaded: LoadedWorkspaceLayoutRead) => void) | null = null

/** Tests freeze partition reads to catch mutations; null removes the observer. */
export function observeWorkspaceLayoutPartitionReads(
  next: ((loaded: LoadedWorkspaceLayoutRead) => void) | null
): void {
  if (OBSERVE_LAYOUT_STREAM) {
    partitionReadObserver = next
  }
}

export function workspaceLayoutPartitionReadObserver():
  | ((loaded: LoadedWorkspaceLayoutRead) => void)
  | null {
  return OBSERVE_LAYOUT_STREAM ? partitionReadObserver : null
}

export function captureObservedShown<T>(shown: ReadonlyMap<string, T>): Map<string, T> | null {
  if (!OBSERVE_LAYOUT_STREAM) {
    return null
  }
  if (workspaceLayoutFrameObserver()) {
    return new Map(shown)
  }
  return import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test'
    ? captureShownForOracle(shown)
    : null
}

export function notifyLayoutStreamState(
  shown: ReadonlyMap<string, { layout: PublishedWorkspaceLayout }>,
  fresh: () => ReadonlyMap<string, PublishedWorkspaceLayout>,
  reason: string,
  frame?: WorkspaceLayoutRecordsFrame,
  before?: ReadonlyMap<string, { layout: PublishedWorkspaceLayout }> | null,
  titlesOnly = false
): void {
  if (!OBSERVE_LAYOUT_STREAM) {
    return
  }
  if (frame) {
    workspaceLayoutFrameObserver()?.({
      frame,
      before: before ? new Map([...before].map(([key, { layout }]) => [key, layout])) : new Map(),
      fresh,
      titlesOnly
    })
  }
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyLayoutStreamState(shown, fresh, reason, frame, before)
  }
}
