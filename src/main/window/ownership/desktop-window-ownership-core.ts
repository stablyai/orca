import {
  MAIN_WINDOW_KEY,
  type WindowClaim,
  type WindowOwnershipPayload,
  type WindowOwnershipSnapshot,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type {
  OtherWindowTabOverview,
  WindowBoundsRect
} from '../../../shared/window-ownership/window-ownership-contracts'
import {
  settleHeldPtyInput,
  type MainHeldPtyInputSegment
} from '../../ipc/pty/delivery/pty-window-holder-bridge'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { appWindowByKey } from '../app-window-registry'
import type { SecondaryAppWindowKind } from '../window-list/window-list-types'
import { waitUntilDesktopWindowReady } from './desktop-window-readiness'

export type DesktopRestoredWindowRecord = {
  readonly kind: SecondaryAppWindowKind
  readonly payload: WindowOwnershipPayload
  readonly title: string | null
}

/**
 * Ownership callbacks required by the Electron window host.
 * Implemented in-process in main mode and over the control channel in backend mode.
 */
export type DesktopWindowOwnershipCore = {
  ownerOf(ws: WorkspaceIdentity): string
  ownerOfTab(ws: WorkspaceIdentity, tabId: string): string
  hasNonMainOwners(): boolean
  isWindowClosing(windowKey: string): boolean
  /** A move of this workspace is running, so main refuses another one until it ends. */
  isTransferring(ws: WorkspaceIdentity): boolean
  currentClaimsSnapshot(): WindowOwnershipSnapshot
  claimsSnapshot(): Promise<WindowOwnershipSnapshot>
  listOtherWindowTabs(
    askingWindowKey: string
  ): Promise<readonly OtherWindowTabOverview[]> | readonly OtherWindowTabOverview[]
  handleWindowClosing(windowKey: string, bounds: WindowBoundsRect | null): Promise<boolean>
  handleWindowUnregistered(windowKey: string): Promise<void> | void
  handleWindowRendererGone(
    windowKey: string,
    expectedRendererId?: number | null
  ): Promise<void> | void
  waitForOwnershipSettled(): Promise<void>
  waitUntilWindowReady(windowKey: string, timeoutMs: number): Promise<boolean>
  deliverLateHeldInput(
    ptyId: string,
    segments: readonly MainHeldPtyInputSegment[],
    allowedWorkspaces: ReadonlySet<WorkspaceIdentity>,
    rendererId?: number
  ): void
  restoredWindow(windowKey: string): DesktopRestoredWindowRecord | undefined
  hasLayoutSubscription?(windowKey: string): boolean
  describeClaimsTitle?(claims: readonly WindowClaim[]): string | null
}

export type InProcessDesktopWindowOwnershipCoreDeps = {
  readonly runtime: OrcaRuntimeService
  readonly movePtyToOwnerKey: (
    ptyId: string,
    targetWindowKey: string,
    heldInput?: readonly MainHeldPtyInputSegment[]
  ) => boolean
}

export function createInProcessDesktopWindowOwnershipCore(
  deps: InProcessDesktopWindowOwnershipCoreDeps
): DesktopWindowOwnershipCore {
  const { runtime, movePtyToOwnerKey } = deps
  const ownership = runtime.windowOwnership
  return {
    ownerOf: (ws) => ownership.ownerOf(ws),
    ownerOfTab: (ws, tabId) => ownership.groups.ownerOfTab(ws, tabId),
    hasNonMainOwners: () => ownership.hasNonMainOwners(),
    isWindowClosing: (windowKey) => ownership.isWindowClosing(windowKey),
    isTransferring: (ws) => ownership.groups.isTransferring(ws),
    currentClaimsSnapshot: () => ownership.claimsSnapshot(),
    claimsSnapshot: async () => {
      await ownership.claimsReady
      return ownership.claimsSnapshot()
    },
    listOtherWindowTabs: (askingWindowKey) => ownership.groups.listOtherWindowTabs(askingWindowKey),
    handleWindowClosing: (windowKey, bounds) => ownership.handleWindowClosing(windowKey, bounds),
    handleWindowUnregistered: (windowKey) => ownership.handleWindowUnregistered(windowKey),
    handleWindowRendererGone: (windowKey, expectedRendererId) =>
      ownership.handleWindowRendererGone(windowKey, expectedRendererId),
    waitForOwnershipSettled: () => ownership.waitForOwnershipSettled(),
    waitUntilWindowReady: (windowKey, timeoutMs) =>
      typeof runtime.hasLayoutSubscription === 'function' &&
      typeof runtime.onLayoutSubscriptionReady === 'function'
        ? waitUntilDesktopWindowReady(runtime, windowKey, timeoutMs)
        : Promise.resolve(appWindowByKey(windowKey) !== null),
    deliverLateHeldInput: (ptyId, segments, allowedWorkspaces) => {
      const ws = ownership.workspaceOfPty(ptyId)
      if (!ws || !allowedWorkspaces.has(ws)) {
        settleHeldPtyInput(segments, false)
        return
      }
      const ownerKey = ownership.groups.ownerOfPty(ptyId) ?? MAIN_WINDOW_KEY
      if (!movePtyToOwnerKey(ptyId, ownerKey, segments)) {
        settleHeldPtyInput(segments, false)
      }
    },
    restoredWindow: (windowKey) => {
      const restored = ownership.getRestoredWindowRecord(windowKey)
      if (!restored) {
        return undefined
      }
      return {
        kind: restored.kind,
        payload: restored.payload,
        title: ownership.describeClaimsTitle(restored.payload.claims)
      }
    },
    hasLayoutSubscription: (windowKey) => runtime.hasLayoutSubscription(windowKey),
    describeClaimsTitle: (claims) => ownership.describeClaimsTitle(claims)
  }
}
