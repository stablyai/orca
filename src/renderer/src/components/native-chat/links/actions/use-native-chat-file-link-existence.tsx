import {
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore
} from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentRevisionsChanged
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { FileLinkExists } from '../../../../../../shared/native-chat/file-access/native-chat-file-link-tree'
import { useNativeChatFileLinkContext } from './use-native-chat-file-link-context'
import type { NativeChatFileLinkContext } from './native-chat-file-link-context'
import {
  createNativeChatFileLinkExistence,
  NativeChatFileLinkExistenceContext
} from './native-chat-file-link-existence'
import type { NativeChatFileLinkExistence } from '../../../../../../shared/native-chat/file-access/native-chat-file-link-existence'
import { createNativeChatFileLinkHooks } from '../../../../../../shared/native-chat/file-access/native-chat-file-link-hooks'

const { useNativeChatFileLinkExistsFrom, useRecheckNativeChatFileLinksWhenSettled } =
  createNativeChatFileLinkHooks({ useEffect, useMemo, useRef, useSyncExternalStore })
// A caller that owns the transcript's existence, rather than sitting under it, rechecks through this.
export { useRecheckNativeChatFileLinksWhenSettled }

type FileLinkHostEpoch = {
  /** The SSH connection generation while connected; null while it is not. */
  sshUp: string | null
  /** Changes when the runtime host answers again or is paired again. */
  runtime: string
}

function useFileLinkHostEpoch(
  connectionId: string | null | undefined,
  runtimeEnvironmentId: string | null
): FileLinkHostEpoch {
  const sshUp = useAppStoreKey('sshConnectionStates', (sshConnectionStates) => {
    const state = connectionId ? sshConnectionStates.get(connectionId) : undefined
    return state?.status === 'connected' ? String(state.connectionGeneration ?? 0) : null
  })
  const runtimeStatus = useRuntimeHostStatusSelector(runtimeEnvironmentId, (status) =>
    status ? `${status.connectionGeneration ?? 0}:${status.hostContactEpoch ?? 0}` : ''
  )
  const pairing = useSyncExternalStore(onRuntimeEnvironmentRevisionsChanged, () =>
    runtimeEnvironmentId ? getRuntimeEnvironmentRevision(runtimeEnvironmentId) : undefined
  )
  return { sshUp, runtime: `${runtimeStatus}|${pairing ?? ''}` }
}

function useRecheckWhenHostReturns(
  existence: NativeChatFileLinkExistence | null,
  { sshUp, runtime }: FileLinkHostEpoch
): void {
  const seen = useRef<{
    existence: NativeChatFileLinkExistence | null
    sshUp: string | null
    runtime: string
  } | null>(null)
  useEffect(() => {
    const previous = seen.current
    seen.current = { existence, sshUp, runtime }
    // Fresh checkers are already checking their messages; only retained watchers need a host-return retry.
    if (!existence || previous?.existence !== existence) {
      return
    }
    // Only returning/replaced connections can change file answers; disconnects cannot prove deletion.
    const sshReturned = sshUp !== null && sshUp !== previous.sshUp
    if (sshReturned || runtime !== previous.runtime) {
      existence.recheck()
    }
  }, [existence, sshUp, runtime])
}

export function useRecheckNativeChatFileLinksWhenTurnEnds(isWorking: boolean): void {
  useRecheckNativeChatFileLinksWhenSettled(
    useContext(NativeChatFileLinkExistenceContext),
    isWorking
  )
}

/** One per chat view: paths in its transcript are checked on the workspace's host, from the
 *  folder the chat runs in. */

export function useNativeChatTabFileLinkExistence(
  tabId: string,
  isVisible = true
): NativeChatFileLinkExistence | null {
  return useNativeChatFileLinkExistenceFor(useNativeChatFileLinkContext(tabId), isVisible)
}

/** Paths in text that opens files through `context` are checked on its workspace's host. */
export function useNativeChatFileLinkExistenceFor(
  context: NativeChatFileLinkContext | null,
  isVisible = true
): NativeChatFileLinkExistence | null {
  const worktreeId = context?.worktreeId
  const worktreePath = context?.worktreePath
  // Relative paths are checked where they resolve; files are still addressed from the workspace.
  const cwd = context?.pathBase ?? worktreePath
  const runtimeEnvironmentId = context?.runtimeEnvironmentId ?? null
  const hostId = context?.hostId
  const storedConnectionId = useAppStore((s) =>
    worktreeId ? getConnectionIdFromState(s, worktreeId) : null
  )
  // A selected local host has no SSH connection, whichever host is active.
  const connectionId = hostId === LOCAL_EXECUTION_HOST_ID ? null : storedConnectionId
  const rawExistence = useMemo(
    () =>
      worktreeId && worktreePath && cwd
        ? createNativeChatFileLinkExistence({
            cwd,
            worktreeId,
            worktreePath,
            runtimeEnvironmentId,
            hostId,
            connectionId
          })
        : null,
    [connectionId, cwd, hostId, runtimeEnvironmentId, worktreeId, worktreePath]
  )
  const isVisibleRef = useRef(isVisible)
  const pendingRecheckForRef = useRef<NativeChatFileLinkExistence | null>(null)
  const existence = useMemo(
    () =>
      rawExistence
        ? {
            ...rawExistence,
            recheck: () => {
              if (!isVisibleRef.current) {
                pendingRecheckForRef.current = rawExistence
                return
              }
              pendingRecheckForRef.current = null
              rawExistence.recheck()
            }
          }
        : null,
    [rawExistence]
  )
  // Why useLayoutEffect: runs before child turn-end effects so a tab hiding in the same commit defers recheck.
  useLayoutEffect(() => {
    isVisibleRef.current = isVisible
    if (isVisible && rawExistence && pendingRecheckForRef.current === rawExistence) {
      pendingRecheckForRef.current = null
      rawExistence.recheck()
    }
  }, [rawExistence, isVisible])
  useRecheckWhenHostReturns(existence, useFileLinkHostEpoch(connectionId, runtimeEnvironmentId))
  return existence
}

/** Undefined when this chat cannot open files, so nothing is underlined. */
export function useNativeChatFileLinkExists(
  enabled: boolean,
  streaming: boolean
): FileLinkExists | undefined {
  return useNativeChatFileLinkExistsFrom(
    useContext(NativeChatFileLinkExistenceContext),
    enabled,
    streaming
  )
}

/** Whether this chat's detected paths are read as Windows paths. */
export function useNativeChatFileLinkWindowsHost(): boolean {
  return useContext(NativeChatFileLinkExistenceContext)?.windowsHost ?? false
}

/** The folder name this chat's relative paths resolve from. */
export function useNativeChatFileLinkRootName(): string | undefined {
  return useContext(NativeChatFileLinkExistenceContext)?.rootName
}
