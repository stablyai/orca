import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '../../../../store/index'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type {
  DiscoveredSkill,
  SkillDiscoveryResult
} from '../../../../../../shared/skills/discovery/skills'
import { getNativeChatAgentProfile } from '../../../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { isNativeChatSkillForAgent } from '../../../../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  isNativeChatSkillDiscoveryAwaitingDirectory,
  resolveNativeChatSkillDiscoveryContext,
  selectNativeChatSkillStateInputs,
  type NativeChatSkillDiscoveryContext
} from './native-chat-skill-discovery-context'

// The host scan budget honored by runtime targets that respect timeoutMs.
const DISCOVERY_TIMEOUT_MS = 10_000
// Exceed WSL’s sequential metadata (5s) and walk (10s) budgets so host timeouts win over the local backstop.
const DISCOVERY_BACKSTOP_TIMEOUT_MS = 18_000

export type NativeChatSkillDiscovery = {
  status: 'idle' | 'loading' | 'ready' | 'error'
  skills: DiscoveredSkill[]
  error: Error | null
  errorKind?: 'unavailable' | 'timeout' | 'host' | 'unknown'
  retry: () => void
}

type StoredDiscoveryState = Omit<NativeChatSkillDiscovery, 'retry'> & {
  contextKey: string | null
}

const IDLE_STATE: StoredDiscoveryState = {
  status: 'idle',
  skills: [],
  error: null,
  contextKey: null
}
// No context yet, but one is on its way: reads as loading rather than as a failed scan.
const AWAITING_CONTEXT_STATE: StoredDiscoveryState = {
  status: 'loading',
  skills: [],
  error: null,
  contextKey: null
}
const MISSING_CONTEXT_STATE: StoredDiscoveryState = {
  status: 'error',
  skills: [],
  error: new Error('Skill discovery context is unavailable.'),
  errorKind: 'unknown',
  contextKey: null
}
const selectNoSkillStateInputs = (): null => null
const inFlightDiscovery = new Map<string, Promise<SkillDiscoveryResult>>()

export function useNativeChatSkills(
  agent: AgentType,
  terminalTabId: string,
  enabled = false,
  launchWorktreeId?: string
): NativeChatSkillDiscovery {
  // Closed is the common state, so the tab-map subscription only runs while the picker is open.
  const inputs = useAppStore(
    useShallow(enabled ? selectNativeChatSkillStateInputs : selectNoSkillStateInputs)
  )
  const resolvedContext = useMemo(
    () =>
      inputs
        ? resolveNativeChatSkillDiscoveryContext(inputs, terminalTabId, launchWorktreeId)
        : null,
    [inputs, terminalTabId, launchWorktreeId]
  )
  const contextKey = resolvedContext?.key ?? null
  const contextRef = useRef(resolvedContext)
  useLayoutEffect(() => {
    contextRef.current = resolvedContext
  })
  const awaitingContext = useMemo(
    () =>
      inputs !== null &&
      !resolvedContext &&
      isNativeChatSkillDiscoveryAwaitingDirectory(inputs, terminalTabId),
    [inputs, resolvedContext, terminalTabId]
  )
  const [state, setState] = useState<StoredDiscoveryState>(IDLE_STATE)
  const [cachedResults, setCachedResults] = useState<ReadonlyMap<string, SkillDiscoveryResult>>(
    () => new Map()
  )
  const [retryGeneration, setRetryGeneration] = useState(0)
  // Last answer per pane, shown at once on reopen while the host is asked again.
  const paneDiscoveryCache = useRef(new Map<string, SkillDiscoveryResult>())
  // Panes already asked during this open; effect re-runs must not re-query the host.
  const checkedThisOpen = useRef(new Set<string>())
  // Consume retry intent once; a generation-wide force flag would leak across pane switches.
  const forceNextDiscovery = useRef(false)
  const profile = getNativeChatAgentProfile(agent)

  useEffect(() => {
    let cancelled = false
    const context = contextRef.current
    if (!profile || !enabled || !context) {
      // Without a current pane, discard retry intent before it can force another pane’s scan.
      forceNextDiscovery.current = false
      // The next open asks the host again so skills installed meanwhile appear.
      checkedThisOpen.current.clear()
      setState(IDLE_STATE)
      return
    }
    if (context.executionHostKind === 'ssh') {
      setState({
        status: 'error',
        skills: [],
        error: new Error('Skill discovery is unavailable for SSH hosts.'),
        errorKind: 'unavailable',
        contextKey: context.key
      })
      return
    }

    const paneCacheKey = context.key
    const cached = paneDiscoveryCache.current.get(paneCacheKey)
    setState((prev) => {
      if (cached) {
        if (
          prev.contextKey === paneCacheKey &&
          prev.status === 'ready' &&
          prev.skills === cached.skills &&
          prev.error === null
        ) {
          return prev
        }
        return { status: 'ready', skills: cached.skills, error: null, contextKey: paneCacheKey }
      }
      if (prev.contextKey === paneCacheKey && prev.status === 'loading') {
        return prev
      }
      return { status: 'loading', skills: [], error: null, contextKey: paneCacheKey }
    })
    if (cached && checkedThisOpen.current.has(paneCacheKey)) {
      return
    }
    // Explicit Retry bypasses shared host scans; passive discovery reuses them.
    const forced = forceNextDiscovery.current
    forceNextDiscovery.current = false
    const request = getOrStartDiscovery(context, forced)
    void request.then(
      (result) => {
        paneDiscoveryCache.current.set(paneCacheKey, result)
        setCachedResults((prev) => new Map(prev).set(paneCacheKey, result))
        // A scan that settles after close still seeds the next open but must not count as its check.
        if (cancelled) {
          return
        }
        checkedThisOpen.current.add(paneCacheKey)
        setState({ status: 'ready', skills: result.skills, error: null, contextKey: paneCacheKey })
      },
      (reason) => {
        if (cancelled) {
          return
        }
        const error = reason instanceof Error ? reason : new Error(String(reason))
        const timedOut = /timed?\s*out|timeout/i.test(error.message)
        checkedThisOpen.current.add(paneCacheKey)
        if (cached) {
          // A failed recheck keeps the last good list rather than hiding it behind an error.
          return
        }
        setState({
          status: 'error',
          skills: [],
          error,
          errorKind: timedOut
            ? 'timeout'
            : context.executionHostKind === 'runtime'
              ? 'host'
              : 'unknown',
          contextKey: paneCacheKey
        })
      }
    )
    return () => {
      cancelled = true
    }
  }, [agent, contextKey, enabled, profile, retryGeneration])

  const cachedResult = contextKey ? cachedResults.get(contextKey) : undefined
  const effectiveState = useMemo((): StoredDiscoveryState => {
    if (!profile || !enabled) {
      return IDLE_STATE
    }
    if (!contextKey) {
      return awaitingContext ? AWAITING_CONTEXT_STATE : MISSING_CONTEXT_STATE
    }
    if (state.contextKey === contextKey) {
      return state
    }
    return cachedResult
      ? { status: 'ready', skills: cachedResult.skills, error: null, contextKey }
      : { status: 'loading', skills: [], error: null, contextKey }
  }, [awaitingContext, cachedResult, contextKey, enabled, profile, state])
  const visibleSkills = useMemo(() => {
    if (!profile || effectiveState.status !== 'ready') {
      return []
    }
    return cachedResult
      ? effectiveState.skills.filter((skill) =>
          isNativeChatSkillForAgent(agent, skill, cachedResult)
        )
      : []
  }, [agent, cachedResult, effectiveState.skills, effectiveState.status, profile])

  const retry = useCallback(() => {
    forceNextDiscovery.current = true
    const currentKey = contextRef.current?.key
    if (currentKey) {
      paneDiscoveryCache.current.delete(currentKey)
      setCachedResults((prev) => {
        if (!prev.has(currentKey)) {
          return prev
        }
        const next = new Map(prev)
        next.delete(currentKey)
        return next
      })
      setState({ status: 'loading', skills: [], error: null, contextKey: currentKey })
    }
    setRetryGeneration((generation) => generation + 1)
  }, [])
  return useMemo(
    () => ({
      status: effectiveState.status,
      skills: visibleSkills,
      error: effectiveState.error,
      ...(effectiveState.errorKind ? { errorKind: effectiveState.errorKind } : {}),
      retry
    }),
    [effectiveState.error, effectiveState.errorKind, effectiveState.status, retry, visibleSkills]
  )
}

function getOrStartDiscovery(
  context: NativeChatSkillDiscoveryContext,
  refresh = false
): Promise<SkillDiscoveryResult> {
  const existing = inFlightDiscovery.get(context.key)
  if (existing && !refresh) {
    return existing
  }
  // Local runtime.call ignores timeoutMs; enforce a renderer deadline so stalled scans cannot load forever.
  const request = withDiscoveryTimeout(
    callRuntimeRpc<SkillDiscoveryResult>(
      context.runtimeTarget,
      'skills.discover',
      refresh ? { ...context.discoveryTarget, refresh: true } : context.discoveryTarget,
      {
        timeoutMs: DISCOVERY_TIMEOUT_MS
      }
    ),
    DISCOVERY_BACKSTOP_TIMEOUT_MS
  ).finally(() => {
    if (inFlightDiscovery.get(context.key) === request) {
      inFlightDiscovery.delete(context.key)
    }
  })
  inFlightDiscovery.set(context.key, request)
  return request
}

function withDiscoveryTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Skill discovery timed out.')), timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (reason) => {
        clearTimeout(timer)
        reject(reason)
      }
    )
  })
}
