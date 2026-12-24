import { useCallback, useSyncExternalStore } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  runCodeBlockScript,
  type CodeBlockRunState
} from '../../../../../shared/code-block-terminal-run'
import type { CodeBlockScript } from '../../../../../shared/code-block-terminal-script'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RpcMethodName } from '../../../../../shared/rpc-contract/rpc-params-catalog.generated'

// Outside React, so a run and its output survive the transcript unmounting its block.
const runs = new Map<string, CodeBlockRunState>()
const listeners = new Set<() => void>()
// Finished runs past this many, oldest first, give their output back; running ones always stay.
const KEPT_RUNS_MAX = 100

function setRun(key: string, state: CodeBlockRunState): void {
  runs.delete(key)
  runs.set(key, state)
  for (const [oldKey, old] of runs) {
    if (runs.size <= KEPT_RUNS_MAX) {
      break
    }
    if (old.status !== 'running') {
      runs.delete(oldKey)
    }
  }
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The latest run of the block at `key`, if Play ran it. */
export function useNativeChatCodeBlockRun(key: string): CodeBlockRunState | undefined {
  return useSyncExternalStore(
    subscribe,
    useCallback(() => runs.get(key), [key])
  )
}

/** Runs `block` in the chat's workspace on the chat's own host, unless the block at `key` still runs. */
export function startNativeChatCodeBlockRun(
  key: string,
  target: RuntimeClientTarget,
  worktreeId: string,
  block: CodeBlockScript
): void {
  if (runs.get(key)?.status === 'running') {
    return
  }
  void runCodeBlockScript({
    worktreeId,
    block,
    onUpdate: (state) => setRun(key, state),
    call: async <T>(method: RpcMethodName, params: unknown): Promise<T> =>
      await callRuntimeRpc<T>(target, method, params)
  })
}
