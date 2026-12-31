import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '../../../../store/index'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  DiscoveredSkill,
  SkillDiscoveryResult
} from '../../../../../../shared/skills/discovery/skills'
import { getNativeChatAgentProfile } from '../../../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { nativeChatSkillsForAgent } from '../../../../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { createPaneDiscoveryCache } from './native-chat-skill-discovery-cache'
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
  /** The last read for this chat's folder, whether or not the menu is open; undefined before it. */
  lastRead: () => NativeChatSkillsRead | undefined
}

export type NativeChatSkillsRead = {
  skills: DiscoveredSkill[]
  /** The home folder of the machine they are on, when its scan says. */
  home?: string
}

type StoredDiscoveryState = Omit<NativeChatSkillDiscovery, 'retry' | 'lastRead'> & {
  contextKey: string | null
}

const EMPTY_SKILLS: DiscoveredSkill[] = []
const IDLE_STATE: StoredDiscoveryState = {
  status: 'idle',
  skills: EMPTY_SKILLS,
  error: null,
  contextKey: null
}
// No context yet, but one is on its way: reads as loading rather than as a failed scan.
const AWAITING_CONTEXT_STATE: StoredDiscoveryState = {
  status: 'loading',
  skills: EMPTY_SKILLS,
  error: null,
  contextKey: null
}
const MISSING_CONTEXT_STATE: StoredDiscoveryState = {
  status: 'error',
  skills: EMPTY_SKILLS,
  error: new Error('Skill discovery context is unavailable.'),
  errorKind: 'unknown',
  contextKey: null
}
const SSH_UNAVAILABLE_STATE: StoredDiscoveryState = {
  status: 'error',
  skills: EMPTY_SKILLS,
  error: new Error('Skill discovery is unavailable for SSH hosts.'),
  errorKind: 'unavailable',
  contextKey: null
}
const selectNoSkillStateInputs = (): null => null
const inFlightDiscovery = new Map<string, Promise<SkillDiscoveryResult>>()

export function useNativeChatSkills(
  agent: AgentType,
  terminalTabId: string,
  enabled = false,
  launchWorktreeId?: string,
  /** The machine of a launch in no workspace yet, whose own skills it lists. */
  launchHost?: RuntimeClientTarget
): NativeChatSkillDiscovery {
  // Closed is the common state, so the tab-map subscription only runs while the picker is open.
  const inputs = useAppStore(
    useShallow(enabled ? selectNativeChatSkillStateInputs : selectNoSkillStateInputs)
  )
  const resolvedContext = useMemo(
    () =>
      inputs
        ? resolveNativeChatSkillDiscoveryContext(
            inputs,
            terminalTabId,
            launchWorktreeId,
            launchHost
          )
        : null,
    [inputs, terminalTabId, launchWorktreeId, launchHost]
  )
  const contextKey = resolvedContext?.key ?? null
  const executionHostKind = resolvedContext?.executionHostKind ?? null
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
  // Per-slot external store so late scans seed future opens in O(1) without re-rendering idle/other contexts.
  const [paneDiscoveryCache] = useState(createPaneDiscoveryCache)
  const [errorState, setErrorState] = useState<StoredDiscoveryState | null>(null)
  const [retryGeneration, setRetryGeneration] = useState(0)
  // Panes already asked during this open; effect re-runs must not re-query the host.
  const checkedThisOpen = useRef(new Set<string>())
  // Latest scan per key so a superseded pre-retry scan cannot overwrite a fresher retry.
  const latestRequestByKey = useRef(new Map<string, Promise<SkillDiscoveryResult>>())
  // Consume retry intent once; a generation-wide force flag would leak across pane switches.
  const forceNextDiscovery = useRef(false)
  const profile = getNativeChatAgentProfile(agent)
  const activeContextKey = profile && enabled && executionHostKind !== 'ssh' ? contextKey : null

  const subscribeToActiveCache = useCallback(
    (listener: () => void) => paneDiscoveryCache.subscribe(activeContextKey, listener),
    [activeContextKey, paneDiscoveryCache]
  )
  const getActiveCachedResult = useCallback(
    () => (activeContextKey ? paneDiscoveryCache.get(activeContextKey) : undefined),
    [activeContextKey, paneDiscoveryCache]
  )
  const cachedResult = useSyncExternalStore(
    subscribeToActiveCache,
    getActiveCachedResult,
    getActiveCachedResult
  )

  useEffect(() => {
    let cancelled = false
    const context = contextRef.current
    if (!profile || !enabled || !context) {
      // Without a current pane, discard retry intent before it can force another pane’s scan.
      forceNextDiscovery.current = false
      // The next open asks the host again so skills installed meanwhile appear.
      checkedThisOpen.current.clear()
      setErrorState(null)
      return
    }
    if (context.executionHostKind === 'ssh') {
      forceNextDiscovery.current = false
      setErrorState(null)
      return
    }

    const paneCacheKey = context.key
    const cached = paneDiscoveryCache.get(paneCacheKey)
    setErrorState(null)
    if (cached && checkedThisOpen.current.has(paneCacheKey)) {
      return
    }
    // Explicit Retry bypasses shared host scans; passive discovery reuses them.
    const forced = forceNextDiscovery.current
    forceNextDiscovery.current = false
    const request = getOrStartDiscovery(context, forced)
    latestRequestByKey.current.set(paneCacheKey, request)
    void request.then(
      (result) => {
        if (latestRequestByKey.current.get(paneCacheKey) === request) {
          latestRequestByKey.current.delete(paneCacheKey)
          paneDiscoveryCache.set(paneCacheKey, result)
        }
        // A scan that settles after close still seeds the next open but must not count as its check.
        if (cancelled) {
          return
        }
        checkedThisOpen.current.add(paneCacheKey)
      },
      (reason) => {
        if (latestRequestByKey.current.get(paneCacheKey) === request) {
          latestRequestByKey.current.delete(paneCacheKey)
        }
        if (cancelled) {
          return
        }
        const error = reason instanceof Error ? reason : new Error(String(reason))
        const timedOut = /timed?\s*out|timeout/i.test(error.message)
        checkedThisOpen.current.add(paneCacheKey)
        if (paneDiscoveryCache.get(paneCacheKey)) {
          // A failed recheck keeps the last good list rather than hiding it behind an error.
          return
        }
        setErrorState({
          status: 'error',
          skills: EMPTY_SKILLS,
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
  }, [agent, contextKey, enabled, paneDiscoveryCache, profile, retryGeneration])

  const effectiveState = useMemo((): StoredDiscoveryState => {
    if (!profile || !enabled) {
      return IDLE_STATE
    }
    if (!contextKey) {
      return awaitingContext ? AWAITING_CONTEXT_STATE : MISSING_CONTEXT_STATE
    }
    if (executionHostKind === 'ssh') {
      return SSH_UNAVAILABLE_STATE
    }
    if (cachedResult) {
      return { status: 'ready', skills: cachedResult.skills, error: null, contextKey }
    }
    if (errorState && errorState.contextKey === contextKey) {
      return errorState
    }
    return { status: 'loading', skills: EMPTY_SKILLS, error: null, contextKey }
  }, [awaitingContext, cachedResult, contextKey, enabled, errorState, executionHostKind, profile])
  const visibleSkills = useMemo(() => {
    if (!profile || effectiveState.status !== 'ready' || !cachedResult) {
      return EMPTY_SKILLS
    }
    return nativeChatSkillsForAgent(agent, cachedResult)
  }, [agent, cachedResult, effectiveState.status, profile])

  const retry = useCallback(() => {
    forceNextDiscovery.current = true
    const currentKey = contextRef.current?.key
    if (currentKey) {
      latestRequestByKey.current.delete(currentKey)
      paneDiscoveryCache.delete(currentKey)
      checkedThisOpen.current.delete(currentKey)
    }
    setErrorState(null)
    setRetryGeneration((generation) => generation + 1)
  }, [paneDiscoveryCache])
  const lastRead = useCallback((): NativeChatSkillsRead | undefined => {
    const context = resolveNativeChatSkillDiscoveryContext(
      selectNativeChatSkillStateInputs(useAppStore.getState()),
      terminalTabId,
      launchWorktreeId,
      launchHost
    )
    // None while the chat's folder is still awaited, which is no read.
    const result = context ? paneDiscoveryCache.get(context.key) : undefined
    return result
      ? { skills: nativeChatSkillsForAgent(agent, result), home: scannedHome(result) }
      : undefined
  }, [agent, launchHost, launchWorktreeId, paneDiscoveryCache, terminalTabId])
  return useMemo(
    () => ({
      status: effectiveState.status,
      skills: visibleSkills,
      error: effectiveState.error,
      ...(effectiveState.errorKind ? { errorKind: effectiveState.errorKind } : {}),
      retry,
      lastRead
    }),
    [
      effectiveState.error,
      effectiveState.errorKind,
      effectiveState.status,
      lastRead,
      retry,
      visibleSkills
    ]
  )
}

// Every scan lists it, there or not, and no setting moves it.
const HOME_SKILLS = /[\\/]\.agents[\\/]skills$/

function scannedHome({ sources }: SkillDiscoveryResult): string | undefined {
  return sources
    .find(
      ({ sourceKind, owner, path }) =>
        sourceKind === 'home' && owner === null && HOME_SKILLS.test(path)
    )
    ?.path.replace(HOME_SKILLS, '')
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
