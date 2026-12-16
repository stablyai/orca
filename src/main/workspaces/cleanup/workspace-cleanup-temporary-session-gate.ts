import type { WorkspaceCleanupTerminalRuntime } from './workspace-cleanup-terminal-activity'
import { peekOpenedAgentSessionRecordStore } from '../../runtime/agent-session/records/agent-session-record-store-slot'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionLeasePossiblyWriting } from '../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import {
  nativeChatScratchFolderName,
  nativeChatScratchRootFor
} from '../../native-chat/conversation-files/native-chat-scratch-folder'
import { listAgentProcessRoots } from '../../memory/agent-process-registry'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import {
  chatTemporaryRoot,
  type ChatTemporaryOptions
} from '../../native-chat/conversation-files/native-chat-temporary-storage'
import { proveTemporaryGeneratedOutput } from '../../native-chat/conversation-files/native-chat-temporary-git-output-proof'
import { readWorkspaceCleanupTerminalActivity } from './workspace-cleanup-terminal-activity'
import { join } from 'node:path'
import { realpath } from 'node:fs/promises'
import { withWorkspaceCleanupTimeout } from '../../ipc/workspace-cleanup/workspace-cleanup-scan-primitives'

export function createWorkspaceCleanupTemporaryOptions(
  runtime: WorkspaceCleanupTerminalRuntime,
  directory: string,
  generated: boolean,
  incomplete: () => void,
  signal?: AbortSignal,
  blocked?: { active: Set<string>; unknown: Set<string> },
  scope: ChatTemporaryOptions['scope'] = 'temporary'
): ChatTemporaryOptions {
  const currentStore = () => {
    const store = peekOpenedAgentSessionRecordStore()
    return store && !store.readOnly ? store : null
  }
  const records = currentStore()
  const names = new Map(
    (records?.listHeldSessionIds() ?? []).map((id) => [nativeChatScratchFolderName(id), id])
  )
  return {
    scope,
    discardGeneratedOutputs: generated,
    signal,
    onIncomplete: incomplete,
    listHeld: () => {
      const store = currentStore()
      return store ? new Set(store.listHeldSessionIds().map(nativeChatScratchFolderName)) : null
    },
    isGeneratedOutput: (checkout, output) =>
      proveTemporaryGeneratedOutput(checkout, output, signal),
    canRemoveSession: async (key, currentPath) => {
      signal?.throwIfAborted()
      const active = (): false => {
        blocked?.active.add(key)
        return false
      }
      const unknown = (): null => {
        blocked?.unknown.add(key)
        incomplete()
        return null
      }
      const store = currentStore()
      if (!store) {
        return unknown()
      }
      const id =
        names.get(key) ??
        store.listHeldSessionIds().find((id) => nativeChatScratchFolderName(id) === key)
      if (id) {
        const record = store.getRecord(id)
        const status = getStructuredAgentSessionHost()?.readStatusSummary(id)
        if (!record || record.lease.unreconciled) {
          return unknown()
        }
        if (
          agentSessionLeasePossiblyWriting(record.lease) ||
          status?.hostExecutionOwned ||
          status?.status === 'working' ||
          status?.status === 'attention'
        ) {
          return active()
        }
        if (
          (await withWorkspaceCleanupTimeout(
            () =>
              readWorkspaceCleanupTerminalActivity(runtime, record.location.workspaceId, new Map()),
            5_000,
            'Could not verify workspace terminals',
            signal
          )) !== 'idle'
        ) {
          return unknown()
        }
      } else {
        const roots = listAgentProcessRoots()
        if (roots.some((root) => root.agentSessionId === null)) {
          return unknown()
        }
        if (
          roots.some(
            (root) =>
              root.agentSessionId && nativeChatScratchFolderName(root.agentSessionId) === key
          )
        ) {
          return active()
        }
      }
      const provider = runtime.getLocalProvider()
      if (!provider) {
        return unknown()
      }
      try {
        const folder = join(
          scope === 'scratch-generated'
            ? nativeChatScratchRootFor(directory)
            : chatTemporaryRoot(directory),
          key
        )
        const ptys = await provider.listProcesses({
          deadlineMs: Date.now() + 5_000,
          includeUnrouted: true
        })
        const activeCwd = await withWorkspaceCleanupTimeout(
          async (probeSignal) => {
            probeSignal.throwIfAborted()
            const roots = await Promise.all(
              [folder, ...(currentPath ? [currentPath] : [])].map((path) =>
                realpath(path).catch(() => path)
              )
            )
            for (const pty of ptys) {
              probeSignal.throwIfAborted()
              const cwd = await provider.getCwd(pty.id)
              probeSignal.throwIfAborted()
              if (!cwd) {
                throw new Error('Could not verify terminal working directory')
              }
              const canonical = await realpath(cwd)
              probeSignal.throwIfAborted()
              if (roots.some((root) => isPathInsideOrEqual(root, canonical))) {
                return true
              }
            }
            return false
          },
          5_000,
          'Could not verify current terminal paths',
          signal
        )
        if (activeCwd) {
          return active()
        }
      } catch {
        return unknown()
      }
      signal?.throwIfAborted()
      if (currentStore() !== store) {
        return unknown()
      }
      if (id) {
        const latest = store.getRecord(id)
        const status = getStructuredAgentSessionHost()?.readStatusSummary(id)
        if (!latest || latest.lease.unreconciled) {
          return unknown()
        }
        if (
          agentSessionLeasePossiblyWriting(latest.lease) ||
          status?.hostExecutionOwned ||
          status?.status === 'working' ||
          status?.status === 'attention'
        ) {
          return active()
        }
      } else {
        if (store.listHeldSessionIds().some((id) => nativeChatScratchFolderName(id) === key)) {
          return active()
        }
        const roots = listAgentProcessRoots()
        if (roots.some((root) => root.agentSessionId === null)) {
          return unknown()
        }
        if (
          roots.some(
            (root) =>
              root.agentSessionId && nativeChatScratchFolderName(root.agentSessionId) === key
          )
        ) {
          return active()
        }
      }
      return true
    }
  }
}

export function createWorkspaceCleanupTemporarySessionGate(
  runtime: WorkspaceCleanupTerminalRuntime,
  directory: string
): NonNullable<ChatTemporaryOptions['canRemoveSession']> {
  return createWorkspaceCleanupTemporaryOptions(runtime, directory, false, () => {})
    .canRemoveSession!
}
