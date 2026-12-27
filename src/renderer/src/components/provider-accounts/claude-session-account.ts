import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { runtimeTargetSupportsCapability } from '@/runtime/rpc/compatibility/runtime-target-capability'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getClaudeAccountRosterSyncKey } from '../status-bar/accounts/provider-account-sync-key'
import { useRemoteClaudeAccounts } from './use-remote-claude-accounts'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  CLAUDE_SESSION_ACCOUNT_CAPABILITY,
  type ClaudeSessionAccount,
  type ClaudeSessionAccountSnapshot
} from '../../../../shared/agent-session/lifecycle/accounts/claude-session-account'

function accountResource(target: RuntimeClientTarget, sessionId: string) {
  let snapshot: ClaudeSessionAccountSnapshot | null = null
  let pending: Promise<void> | null = null
  let generation = 0
  let again = false
  let choosing = false
  const listeners = new Set<() => void>()
  const publish = (next: ClaudeSessionAccountSnapshot | null) => {
    snapshot = next
    for (const listener of listeners) {
      listener()
    }
  }
  const load = (): Promise<void> => {
    if (pending || choosing) {
      again = true
      return pending ?? Promise.resolve()
    }
    const request = ++generation
    pending = (async () => {
      let next: ClaudeSessionAccountSnapshot | null = null
      try {
        if (await runtimeTargetSupportsCapability(target, CLAUDE_SESSION_ACCOUNT_CAPABILITY)) {
          next = await callStructuredAgentSession<ClaudeSessionAccountSnapshot | null>(
            target,
            'agentSession.claudeAccount',
            { sessionId }
          )
        }
      } catch {
        /* A disconnected or older host has no account choice. */
      }
      if (request === generation) {
        publish(next)
      }
    })().finally(() => {
      pending = null
      if (again && listeners.size && !choosing) {
        again = false
        void load()
      }
    })
    return pending
  }
  const feed = getStructuredAgentSessionStatusFeed(target)
  let stamp = ''
  const changed = () => {
    const status = feed.getSnapshot().get(sessionId)
    const next = JSON.stringify([
      status?.agent,
      status?.status,
      status?.hostExecutionOwned,
      status?.hostExecutionPhase,
      status?.claudeAccount?.accountId
    ])
    if (next !== stamp) {
      stamp = next
      void load()
    }
  }
  let stop: (() => void) | undefined
  return {
    read: () => snapshot,
    unused: () => listeners.size === 0,
    load,
    subscribe(listener: () => void) {
      listeners.add(listener)
      if (listeners.size === 1) {
        const deactivate = feed.activate()
        const unsubscribe = feed.subscribeSession(sessionId, changed)
        stop = () => {
          deactivate()
          unsubscribe()
        }
        void load()
      }
      return () => {
        listeners.delete(listener)
        if (!listeners.size) {
          stop?.()
        }
      }
    },
    async choose(account: ClaudeSessionAccount | null) {
      if (!snapshot || choosing) {
        throw new Error('Account unavailable')
      }
      choosing = true
      ++generation
      try {
        const next = await callStructuredAgentSession<ClaudeSessionAccountSnapshot | null>(
          target,
          'agentSession.claudeAccount',
          {
            sessionId,
            choose: { account, expectedFence: snapshot.fence }
          }
        )
        publish(next)
      } finally {
        choosing = false
        again = false
        void load()
      }
    }
  }
}

const resources = new Map<string, ReturnType<typeof accountResource>>()

export function useClaudeSessionAccount(target: RuntimeClientTarget, sessionId: string) {
  const remote = useRemoteClaudeAccounts(target)
  const remoteKey = useMemo(() => JSON.stringify(remote), [remote])
  const key = `${target.kind === 'local' ? 'local' : `environment:${target.environmentId}`}:${sessionId}`
  const resource = useMemo(() => {
    let current = resources.get(key)
    if (!current) {
      if (resources.size >= 128) {
        for (const [key, resource] of resources) {
          if (resource.unused()) {
            resources.delete(key)
          }
        }
      }
      current = accountResource(target, sessionId)
      resources.set(key, current)
    }
    return current
  }, [key, target, sessionId])
  const syncKey = useAppStoreKey('settings', (settings) =>
    target.kind === 'local' ? getClaudeAccountRosterSyncKey(settings) : ''
  )
  useEffect(() => {
    void resource.load()
  }, [resource, syncKey, remoteKey])
  const subscribe = useCallback((listener: () => void) => resource.subscribe(listener), [resource])
  const account = useSyncExternalStore(subscribe, resource.read, resource.read)
  return { account, choose: resource.choose, refresh: resource.load }
}
