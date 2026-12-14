import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import {
  applyBotFoldsCarryOver,
  type BotFoldCarryOverEntry,
  type BotFoldMove,
  type BotFoldStateSlice
} from '../../../shared/ui-chrome/bot-fold-carryover'
import {
  overlayWindowChromeUIState,
  snapshotWindowChromeUIState,
  type WindowChromeUIState
} from '../../../shared/ui-chrome/window-chrome-ui-state'
import {
  MAIN_WINDOW_KEY,
  type BotWindowClaim,
  type WindowClaim
} from '../../../shared/window-ownership/window-claims'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { appWindowByKey } from '../app-window-registry'
import type { WindowListUIStore } from '../window-list/window-list-metadata'

type WindowUIStorePort = Pick<WindowListUIStore, 'get' | 'seed' | 'update'>

function readWindowFoldState(
  windowKey: string,
  nativeSettings: NativeSettingsProjection | null,
  windowUIStore: WindowUIStorePort
): BotFoldStateSlice | undefined {
  if (windowKey === MAIN_WINDOW_KEY) {
    return nativeSettings?.getUI()
  }
  return windowUIStore.get(windowKey)
}

/** Seed a newly opening secondary window's UI chrome with the moved bots' row and chat fold states. */
export function seedMovedBotsFoldState(params: {
  readonly baseUI: WindowChromeUIState
  readonly claims: readonly WindowClaim[]
  readonly resolveBotSourceWindowKey?: (claim: BotWindowClaim) => string
  readonly nativeSettings: NativeSettingsProjection | null
  readonly windowUIStore: WindowUIStorePort
}): WindowChromeUIState {
  const { baseUI, claims, resolveBotSourceWindowKey, nativeSettings, windowUIStore } = params
  const entries: BotFoldCarryOverEntry[] = []
  for (const claim of claims) {
    if (claim.kind !== 'bot') {
      continue
    }
    const sourceWindowKey = resolveBotSourceWindowKey?.(claim) ?? MAIN_WINDOW_KEY
    const source = readWindowFoldState(sourceWindowKey, nativeSettings, windowUIStore)
    if (!source) {
      continue
    }
    entries.push({ bot: claim, source })
  }
  if (entries.length === 0) {
    return baseUI
  }
  const carried = applyBotFoldsCarryOver(baseUI, entries)
  return {
    ...baseUI,
    collapsedGroups: carried.collapsedGroups,
    botChatFolds: carried.botChatFolds
  }
}

/** Carry each moved bot's row and chat fold state from its previous owner window onto its new owner window. */
export function carryOverMovedBotFolds(params: {
  readonly moves: readonly BotFoldMove[]
  readonly nativeSettings: NativeSettingsProjection | null
  readonly windowUIStore: WindowUIStorePort
  readonly notifySecondaryWindow?: (windowKey: string, ui: PersistedUIState) => void
}): void {
  const { moves, nativeSettings, windowUIStore, notifySecondaryWindow } = params
  if (moves.length === 0) {
    return
  }

  // Snapshot every source window before mutating any target so multi-window moves read pre-move state.
  const sourceSnapshots = new Map<string, BotFoldStateSlice | undefined>()
  for (const move of moves) {
    if (!sourceSnapshots.has(move.fromWindowKey)) {
      sourceSnapshots.set(
        move.fromWindowKey,
        readWindowFoldState(move.fromWindowKey, nativeSettings, windowUIStore)
      )
    }
  }

  const movesByTarget = new Map<string, BotFoldCarryOverEntry[]>()
  for (const move of moves) {
    const source = sourceSnapshots.get(move.fromWindowKey)
    if (!source) {
      continue
    }
    const list = movesByTarget.get(move.toWindowKey)
    if (list) {
      list.push({ bot: move.bot, source })
    } else {
      movesByTarget.set(move.toWindowKey, [{ bot: move.bot, source }])
    }
  }

  for (const [toWindowKey, entries] of movesByTarget) {
    if (toWindowKey === MAIN_WINDOW_KEY) {
      if (!nativeSettings) {
        continue
      }
      const targetUI = nativeSettings.getUI()
      const next = applyBotFoldsCarryOver(targetUI, entries)
      if (!next.changed) {
        continue
      }
      void nativeSettings
        .requestCoreWrite({
          kind: 'ui',
          updates: {
            collapsedGroups: next.collapsedGroups,
            botChatFolds: next.botChatFolds
          }
        })
        .catch((error: unknown) => {
          console.warn('[window-ownership] Failed to carry bot fold state back to main:', error)
        })
      continue
    }

    let targetUI = windowUIStore.get(toWindowKey)
    if (!targetUI) {
      const sharedUI = nativeSettings?.getUI()
      targetUI = windowUIStore.seed(
        toWindowKey,
        sharedUI ? snapshotWindowChromeUIState(sharedUI) : { collapsedGroups: [], botChatFolds: {} }
      )
    }
    const next = applyBotFoldsCarryOver(targetUI, entries)
    if (!next.changed) {
      continue
    }
    const updated = windowUIStore.update(toWindowKey, {
      collapsedGroups: next.collapsedGroups,
      botChatFolds: next.botChatFolds
    })
    if (updated && nativeSettings && notifySecondaryWindow) {
      notifySecondaryWindow(
        toWindowKey,
        overlayWindowChromeUIState(nativeSettings.getUI(), updated)
      )
    }
  }
}

/** Notify a live secondary window renderer with its updated per-window UI snapshot. */
export function notifyLiveSecondaryWindowUI(windowKey: string, ui: PersistedUIState): void {
  const entry = appWindowByKey(windowKey)
  if (!entry || entry.window.isDestroyed()) {
    return
  }
  try {
    entry.window.webContents.send('ui:stateChanged', ui)
  } catch {
    // Ignore send to closing secondary window.
  }
}
