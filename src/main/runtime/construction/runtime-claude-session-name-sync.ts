import type { WorkspaceSessionPartitionId } from '../../../shared/workspace-session/teammate-homes-session-partition'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import { renameTabCommandsOf } from '../../../shared/workspace-layout/workspace-layout-commands'
import * as claudeName from '../../claude/transcripts/claude-terminal-session-name'
import {
  CLAUDE_RENAME_HOLD_MS,
  ClaudeTerminalSessionNameSync
} from '../claude-terminal-session-name-sync'
import { terminalIdOf, type WindowLayoutCommand } from '../terminal/layout/runtime-layout-apply'
import { createLaunchedAgentWriteGuard } from '../terminal/wait/launched-agent-write-guard'
import type { OrcaRuntimeWithTerminalWorkerRestartResume } from './orca-runtime-terminal-worker-restart-resume'
import type { RuntimeStore } from './runtime-store-contract'

const CLAUDE_RENAME_RECHECK_MS = 5_000

function waitForRecheckDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export function createRuntimeClaudeSessionNameSync(
  runtime: OrcaRuntimeWithTerminalWorkerRestartResume,
  store: RuntimeStore | null,
  readComposerDraft: (handle: string) => Promise<string | null>
): ClaudeTerminalSessionNameSync {
  return new ClaudeTerminalSessionNameSync({
    isEnabled: () => store?.getSettings().claudeSessionNameSync !== false,
    listRows: () => runtime.getAgentStatusSnapshotFn?.() ?? [],
    readTranscriptPath: (paneKey) =>
      claudeName.newestClaudeTranscriptPath(runtime.getAgentStatusRowsForPane(paneKey)),
    getHandle: (paneKey) => runtime.getTerminalHandleForPaneKey(paneKey),
    waitForEmptyComposer: async (handle, signal, holdMs = CLAUDE_RENAME_HOLD_MS) => {
      const deadline = Date.now() + holdMs
      while (!signal.aborted && Date.now() < deadline) {
        const wait = await runtime.waitForTerminal(handle, {
          condition: 'tui-idle',
          timeoutMs: Math.max(1, deadline - Date.now()),
          signal
        })
        if (wait.satisfied && (await readComposerDraft(handle)) === '') {
          return true
        }
        await waitForRecheckDelay(CLAUDE_RENAME_RECHECK_MS, signal)
      }
      return false
    },
    readComposerDraft,
    sendCommand: async (handle, text, signal, beforeEachWrite) => {
      const guard = createLaunchedAgentWriteGuard(runtime, 'claude')
      try {
        await runtime.sendTerminalAgentPrompt(handle, text, {
          inputKind: 'driving',
          beforeWrite: async (ptyId) => {
            await guard.beforeWrite(ptyId)
            await beforeEachWrite()
          },
          acceptQueued: true,
          observationTimeoutMs: 0,
          signal
        })
      } finally {
        guard.dispose()
      }
    },
    renameTab: (handle, name) => runtime.renameTerminal(handle, name).then(() => {}),
    readCustomTitle: claudeName.readClaudeTranscriptCustomTitle
  })
}

/** Custom tab names main applied, resolved to terminal tab IDs in apply order. */
export function syncAppliedCustomTabRenames(
  store: RuntimeStore,
  hostIdsFor: (worktreeId: string, tabId: string | null) => WorkspaceSessionPartitionId[],
  command: WindowLayoutCommand,
  reply: LayoutApplyReply,
  target: { syncClaudeSessionNameForTab: (tabId: string, title: string | null) => void }
): void {
  if (!reply.ok) {
    return
  }
  const refused = new Set(
    reply.result.untitled?.map((entry) => `${entry.workspace}\0${entry.tabId}`)
  )
  const renames = command.type === 'renameTabs' ? renameTabCommandsOf(command) : [command]
  for (const rename of renames) {
    if (
      rename.type !== 'renameTab' ||
      rename.kind !== 'custom' ||
      refused.has(`${rename.workspace}\0${rename.tabId}`)
    ) {
      continue
    }
    const hostId = hostIdsFor(rename.workspace, rename.tabId)[0]
    const tabId = hostId
      ? terminalIdOf(store, hostId, rename.workspace, rename.tabId)
      : rename.tabId
    target.syncClaudeSessionNameForTab(tabId, rename.title)
  }
}
