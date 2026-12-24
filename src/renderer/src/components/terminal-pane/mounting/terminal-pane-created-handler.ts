import { syncPaneOutputCadences } from '../pty-transport/renderer-active-pty'
import type { ManagedPane, PaneSpawnHints } from '@/lib/pane-manager/pane-manager-types'
import { useAppStore } from '@/store/index'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { createOsc52OscHandler } from '../../../../../shared/terminal/clipboard/osc52-clipboard'
import {
  showOsc52ClipboardBlockedToast,
  showOsc52ClipboardCopyRetryToast
} from '../clipboard/osc52-clipboard-toast'
import { parseOsc7 } from '../emulation/parse-osc7'
import { mergePaneCwdFromOsc7, settlePaneCwdDeferredSpawn } from '../layout/split/resolve-split-cwd'
import {
  deferredSplitPaneConnectionInput,
  beginDeferredSplitPaneHandoff,
  claimDeferredSplitPaneHandoff,
  clearDeferredSplitPaneHandoff,
  discardDeferredSplitPaneHandoffForKey,
  type DeferredSplitPaneHandoffHandle
} from '../layout/split/deferred-split-pane-handoff'
import { guardParserHandler } from '../emulation/terminal-parser-handler-guard'
import { isPaneReplaying } from '../snapshots/replay-guard'
import { connectPanePty } from '../pty-connection/connect-pane-pty'
import { completePaneSpawnPlacement } from '../layout/split/terminal-pane-spawn-placement'
import { createQueuedStartupConsumer } from './queued-pane-startup'
import { resolvePaneSeedCwd } from './pane-seed-cwd'
import { clearQueuedInitialCwdAfterFirstPane } from './queued-initial-cwd'
import type { TerminalPaneManagerOptionsContext } from './terminal-pane-mount-context'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { resolveTerminalInputHostPlatformEvidence } from '../input/terminal-input-host-platform'
import { installTerminalPaneInputHandling } from '../input/terminal-pane-pane-input'
import { installTerminalPaneLinkHandling } from '../links/terminal-pane-pane-links'
import { scheduleRuntimeGraphSync } from '@/runtime/sync-runtime-graph/graph-sync-scheduler'

export function createTerminalPaneCreatedHandler(
  context: TerminalPaneManagerOptionsContext
): (pane: ManagedPane, spawnHints?: PaneSpawnHints) => void {
  // Split spawn hints let the renderer pane appear before a slow inherited-cwd lookup finishes.
  return (pane, spawnHints) => {
    const { deps, refs, ptyDeps, startup, osc7UncHost } = context
    const manager = deps.managerRef.current
    if (!manager) {
      return
    }
    const { settingsRef, paneCwdRef, paneKittyKeyboardModesRef, replayingPanesRef, managerRef } =
      deps
    const { deferredSplitHandoffs } = context
    const paneKey = makePaneKey(deps.tabId, pane.leafId)
    const restoredPtyId = ptyDeps.restoredPtyIdByLeafId?.[pane.leafId]
    const hasAuthoritativeSpawnHint = Boolean(spawnHints?.cwd || spawnHints?.ptyId || restoredPtyId)
    let effectiveSpawnHints = spawnHints
    let claimedDeferredSplitHandoff: ReturnType<typeof claimDeferredSplitPaneHandoff> = null
    let deferredSplitHandoff: DeferredSplitPaneHandoffHandle | undefined
    if (spawnHints?.cwdPromise && !hasAuthoritativeSpawnHint) {
      deferredSplitHandoff = beginDeferredSplitPaneHandoff(paneKey, spawnHints.cwdPromise)
      deferredSplitHandoffs.set(pane.id, deferredSplitHandoff)
    } else if (!hasAuthoritativeSpawnHint) {
      claimedDeferredSplitHandoff = claimDeferredSplitPaneHandoff(paneKey)
      if (claimedDeferredSplitHandoff) {
        deferredSplitHandoff = claimedDeferredSplitHandoff.handle
        deferredSplitHandoffs.set(pane.id, deferredSplitHandoff)
        effectiveSpawnHints = {
          ...spawnHints,
          cwdPromise: claimedDeferredSplitHandoff.cwdPromise
        }
      }
    } else {
      // Restored PTY or explicit spawn hints outrank older deferred records on remount.
      discardDeferredSplitPaneHandoffForKey(paneKey)
    }
    const handoffForInput = deferredSplitHandoff

    const osc52Disposable = pane.terminal.parser.registerOscHandler(
      52,
      guardParserHandler(
        'osc-52-clipboard',
        createOsc52OscHandler({
          getSettingEnabled: () => settingsRef.current?.terminalAllowOsc52Clipboard,
          getReplaying: () => isPaneReplaying(replayingPanesRef, pane.id),
          writeClipboardText: (text) => window.api.ui.writeTerminalClipboardText(text),
          showBlockedWriteToast: showOsc52ClipboardBlockedToast,
          // Web clipboards need a recent gesture that a host round trip can outlive (#33937).
          showWriteFailedToast: isWebClientLocation()
            ? (text) =>
                showOsc52ClipboardCopyRetryToast(text, (retry) =>
                  window.api.ui.writeTerminalClipboardText(retry)
                )
            : undefined
        })
      )
    )
    refs.osc52DisposablesRef.current.set(pane.id, osc52Disposable)

    const existingPaneCwd = paneCwdRef.current.get(pane.id)
    if (!existingPaneCwd) {
      paneCwdRef.current.set(pane.id, {
        cwd: resolvePaneSeedCwd(effectiveSpawnHints?.cwd, ptyDeps.cwd ?? ''),
        confirmed: false,
        ...(effectiveSpawnHints?.cwdPromise
          ? {
              deferredSplitSpawn: true,
              pendingCwd: effectiveSpawnHints.cwdPromise
            }
          : {})
      })
    } else if (effectiveSpawnHints?.cwdPromise && !existingPaneCwd.confirmed) {
      paneCwdRef.current.set(pane.id, {
        ...existingPaneCwd,
        deferredSplitSpawn: true,
        pendingCwd: effectiveSpawnHints.cwdPromise
      })
    }
    if (effectiveSpawnHints?.cwdPromise) {
      const cwdPromise = effectiveSpawnHints.cwdPromise
      // Failed cwd lookup keeps the seed; settled identity remains until bind/failure so stale cleanup cannot erase a newer lookup.
      const applySettledCwd = (cwd: string | null): void => {
        const current = paneCwdRef.current.get(pane.id)
        if (!current || current.confirmed || current.pendingCwd !== cwdPromise) {
          return
        }
        paneCwdRef.current.set(pane.id, {
          cwd: cwd ?? current.cwd,
          confirmed: false,
          ...(current.deferredSplitSpawn ? { deferredSplitSpawn: true } : {}),
          pendingCwd: cwdPromise
        })
      }
      void cwdPromise.then(applySettledCwd, () => applySettledCwd(null))
    }
    const osc7Disposable = pane.terminal.parser.registerOscHandler(
      7,
      guardParserHandler('osc-7-cwd', (data) => {
        const parsedCwd = parseOsc7(data, { uncHost: osc7UncHost })
        if (parsedCwd) {
          const confirmed = !isPaneReplaying(replayingPanesRef, pane.id)
          paneCwdRef.current.set(
            pane.id,
            mergePaneCwdFromOsc7(paneCwdRef.current.get(pane.id), parsedCwd, confirmed)
          )
        }
        return true
      })
    )
    refs.osc7DisposablesRef.current.set(pane.id, osc7Disposable)

    installTerminalPaneInputHandling({
      pane,
      managerRef,
      paneKittyKeyboardModesRef,
      settingsRef,
      getKnownHostPlatform: () =>
        resolveTerminalInputHostPlatformEvidence({
          clientPlatform: getShortcutPlatform(),
          state: useAppStore.getState(),
          statuses: readRuntimeStatuses(),
          worktreeId: deps.worktreeId,
          transport: deps.paneTransportsRef.current.get(pane.id) ?? null
        }).known,
      imeCompositionDisposablesRef: refs.imeCompositionDisposablesRef,
      imeNativeTextForwarderDisposablesRef: refs.imeNativeTextForwarderDisposablesRef
    })
    installTerminalPaneLinkHandling({
      pane,
      managerRef,
      settingsRef,
      refs,
      linkDeps: context.linkDeps,
      fileOpenLinkHint: context.fileOpenLinkHint,
      requestOpenLinksInAppPreference: context.requestOpenLinksInAppPreference,
      getHttpLinkSourceOwnerForPane: context.getHttpLinkSourceOwnerForPane,
      getHttpLinkActionDestinations: context.getHttpLinkActionDestinations,
      getLinkActionContext: context.getLinkActionContext,
      getPaneLinkCwd: context.getPaneLinkCwd,
      getUrlOpenLinkHint: context.getUrlOpenLinkHint,
      onShowSessionRestoredBanner: context.onShowSessionRestoredBanner,
      ptyStartup: ptyDeps.startup
    })

    context.applyAppearance(manager, pane)
    const onQueuedStartupSpawned = createQueuedStartupConsumer(
      ptyDeps.startup,
      startup,
      () => useAppStore.getState().consumeTabStartupCommand(deps.tabId),
      () => useAppStore.getState().pendingStartupByTabId[deps.tabId] === startup
    )
    const panePtyBinding = connectPanePty(pane, manager, {
      ...ptyDeps,
      ...(onQueuedStartupSpawned ? { onQueuedStartupSpawned } : {}),
      ...(effectiveSpawnHints?.cwdPromise
        ? {
            onDeferredCwdSpawnFailed: () => {
              settlePaneCwdDeferredSpawn(
                paneCwdRef.current,
                pane.id,
                effectiveSpawnHints.cwdPromise
              )
              if (handoffForInput) {
                clearDeferredSplitPaneHandoff(handoffForInput)
                deferredSplitHandoffs.delete(pane.id)
              }
            }
          }
        : {}),
      ...(handoffForInput
        ? deferredSplitPaneConnectionInput(
            handoffForInput,
            claimedDeferredSplitHandoff?.preconnectInput
          )
        : {}),
      ...(effectiveSpawnHints?.cwd ? { cwd: effectiveSpawnHints.cwd } : {}),
      ...(effectiveSpawnHints?.cwdPromise ? { cwdPromise: effectiveSpawnHints.cwdPromise } : {}),
      ...(effectiveSpawnHints?.placement
        ? {
            placement: completePaneSpawnPlacement(effectiveSpawnHints.placement, {
              worktreeId: deps.worktreeId,
              tabId: deps.tabId,
              container: deps.containerRef.current
            })
          }
        : {}),
      restoredPtyIdByLeafId: effectiveSpawnHints?.ptyId
        ? {
            ...ptyDeps.restoredPtyIdByLeafId,
            [pane.leafId]: effectiveSpawnHints.ptyId
          }
        : ptyDeps.restoredPtyIdByLeafId,
      restoredLeafId: pane.leafId
    })
    ptyDeps.startup = null
    const nextInitialCwdState = clearQueuedInitialCwdAfterFirstPane(
      refs.queuedInitialCwdRef.current,
      context.defaultTabCwd,
      ptyDeps.cwd ?? ''
    )
    refs.queuedInitialCwdRef.current = nextInitialCwdState.queuedInitialCwd
    ptyDeps.cwd = nextInitialCwdState.ptyCwd
    deps.panePtyBindingsRef.current.set(pane.id, panePtyBinding)
    // Why: a split activates the new pane without onActivePaneChange, so siblings must drop to background here.
    syncPaneOutputCadences(deps.panePtyBindingsRef.current)
    context.syncPaneCount()
    scheduleRuntimeGraphSync()
    context.queueResizeAll()
  }
}
