import { join } from 'node:path'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { HistoryReader } from '../../../daemon/history/restoration/history-reader'
import { legacyScrollbackIsAltScreenOnly } from '../../../daemon/history/restoration/terminal-history-legacy-scrollback-restore'
import { isTerminalHistorySessionDirRecoveryProtectedAsync } from '../../../daemon/history/storage/terminal-history-recovery-quarantine'
import { removeTerminalHistorySessionDir } from '../../../daemon/history/storage/terminal-history-session-tombstone'
import { syncDirectory } from '../../../filesystem/durable-file-write'
import {
  paneHistorySessionDir,
  paneHistorySessionId
} from '../../../persistence/migrating-orcad-catalog/terminal-history/orcad-terminal-history-installer'
import { snapshotReadPaths } from '../../../pty/scrollback/terminal-scrollback-snapshots'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { installParkedTabHistory } from './parked-pane-history-installer'

type LaunchScope = { connectionId: string | null; path?: string }
type ClaimStore = Pick<
  RuntimeStore,
  'getTerminalScrollbackSnapshotReadPaths' | 'whenOrcadMigrationTerminalHistoryInstalled'
> | null
type SessionEditCommit = (
  edit: (session: WorkspaceSessionState) => WorkspaceSessionState | null
) => Promise<void>

export type MovedPaneHistoryClaimResult = {
  sessionId: string | undefined
  /** Persists installed sibling restore ids so release builds find unstarted split panes from saved state. */
  persistSiblingRestoreBindings: () => Promise<void>
}

/**
 * Installs any unbound parked leaves of `tab.parentTabId` and resolves the pane's restore session
 * id (preserving `storedSessionId` when already bound). Fails hard on parked-install hazards so
 * the caller refuses the bind and preserves parked records for retry.
 */
export async function claimMovedPaneHistorySession(input: {
  worktreeId: string
  tab: { parentTabId: string; leafId: string; startupCwd?: string }
  session: WorkspaceSessionState | null | undefined
  resolveLaunchScope: () => Promise<LaunchScope>
  commitSessionEdit?: SessionEditCommit
  store?: ClaimStore
  storedSessionId?: string
}): Promise<MovedPaneHistoryClaimResult> {
  const historyRoot = join(getAppEnvironment().getPath('userData'), 'terminal-history')
  let resolvedScope: LaunchScope | undefined
  const getScope = async (): Promise<LaunchScope> =>
    (resolvedScope ??= await input.resolveLaunchScope())

  // Why: a WSL move installs terminal history off the event loop into the same deterministic dir;
  // wait before inspecting or installing parked leaves so neither outruns nor races the other.
  try {
    await input.store?.whenOrcadMigrationTerminalHistoryInstalled?.()
  } catch {
    // Best-effort wait; migration installs log their own failures and must not block parked restore.
  }

  // Always install unbound parked siblings even when the starting leaf already holds a stored id.
  const installed = await installParkedTabHistory({
    historyRoot,
    worktreeId: input.worktreeId,
    tabId: input.tab.parentTabId,
    session: input.session,
    resolveLocalCwd: async () => {
      const scope = await getScope()
      return scope.connectionId === null ? input.tab.startupCwd || scope.path || '' : null
    },
    readRefPaths: (ref) =>
      input.store?.getTerminalScrollbackSnapshotReadPaths?.(ref) ?? snapshotReadPaths(ref)
  })

  const siblingRestoreBindings = [...installed.entries()]
    .filter(([leafId]) => leafId !== input.tab.leafId)
    .map(([leafId, ptyId]) => ({ leafId, ptyId }))

  const persistSiblingRestoreBindings = async (): Promise<void> => {
    if (!input.commitSessionEdit || siblingRestoreBindings.length === 0) {
      return
    }
    await input.commitSessionEdit((current) => {
      const layout = current.terminalLayoutsByTabId?.[input.tab.parentTabId]
      if (!layout) {
        return null
      }
      const nextPtyIds = { ...layout.ptyIdsByLeafId }
      let changed = false
      for (const { leafId, ptyId } of siblingRestoreBindings) {
        if (!nextPtyIds[leafId]) {
          nextPtyIds[leafId] = ptyId
          changed = true
        }
      }
      if (!changed) {
        return null
      }
      return {
        ...current,
        terminalLayoutsByTabId: {
          ...current.terminalLayoutsByTabId,
          [input.tab.parentTabId]: { ...layout, ptyIdsByLeafId: nextPtyIds }
        }
      }
    })
  }

  if (input.storedSessionId) {
    return { sessionId: input.storedSessionId, persistSiblingRestoreBindings }
  }
  const installedForTarget = installed.get(input.tab.leafId)
  if (installedForTarget) {
    return { sessionId: installedForTarget, persistSiblingRestoreBindings }
  }

  try {
    const sessionId = paneHistorySessionId(
      input.worktreeId,
      makePaneKey(input.tab.parentTabId, input.tab.leafId)
    )
    const probe = await new HistoryReader(historyRoot).probeRestorableHistoryAsync(sessionId)
    if (probe.status !== 'restorable') {
      return { sessionId: undefined, persistSiblingRestoreBindings }
    }
    // Why never over SSH: only this host's own daemon holds the installed history.
    if ((await getScope()).connectionId !== null) {
      return { sessionId: undefined, persistSiblingRestoreBindings }
    }
    if (await legacyScrollbackIsAltScreenOnly(historyRoot, sessionId)) {
      if (
        !(await isTerminalHistorySessionDirRecoveryProtectedAsync(
          paneHistorySessionDir(historyRoot, sessionId)
        ))
      ) {
        await removeTerminalHistorySessionDir(historyRoot, sessionId)
        await syncDirectory(historyRoot)
      }
      return { sessionId: undefined, persistSiblingRestoreBindings }
    }
    return { sessionId, persistSiblingRestoreBindings }
  } catch {
    // Why: moved-pane history lookup is best effort; the pane still starts without prior output.
    return { sessionId: undefined, persistSiblingRestoreBindings }
  }
}
