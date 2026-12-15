import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  DiscoveredSkill,
  SkillDiscoveryResult,
  SkillDiscoverySource,
  SkillDiscoveryTarget,
  SkillSourceKind
} from '../../../../../shared/skills/discovery/skills'
import { markOrchestrationSetupComplete } from '@/components/orchestration/setup/orchestration-setup-state'
import {
  getCachedSkillDiscovery,
  getRuntimeScopedSkillDiscoveryKey
} from './installed-agent-skill-discovery'
import {
  getInstalledAgentSkillVerdict,
  type InstalledAgentSkillScan
} from './installed-agent-skill-verdict'
import {
  hasInstalledAgentSkill,
  hasInstalledAgentSkillNamed,
  isOrchestrationSkillName,
  normalizeSkillName,
  runSkillDiscoveryScan
} from './installed-agent-skill-matching'
import { INSTALLED_AGENT_SKILLS_REFRESHED_EVENT } from './installed-agent-skills-change-event'
import { useActiveSkillDiscoveryRuntimeTarget } from './use-active-skill-discovery-runtime-target'
import {
  useInstalledAgentSkillRefreshListeners,
  useRemoteSkillDiscoveryIdentity
} from './use-remote-skill-discovery-identity'
import { useMountedRef } from '../../useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'

export { hasInstalledAgentSkill, hasInstalledAgentSkillNamed }

const UNRESOLVED_RUNTIME_DISCOVERY_KEY = 'runtime:unresolved'

export const GLOBAL_AGENT_SKILL_SOURCE_KINDS = [
  'home'
] as const satisfies readonly SkillSourceKind[]

type InstalledAgentSkillOptions = {
  agent?: TuiAgent
  runtimeTarget?: RuntimeClientTarget | null
  enabled?: boolean
  discoveryTarget?: SkillDiscoveryTarget
  sourceKinds?: readonly SkillSourceKind[]
}

export type InstalledAgentSkillState = {
  installed: boolean
  loading: boolean
  settled: boolean
  installedUnverifiable: boolean
  error: string | null
  skills: readonly DiscoveredSkill[]
  sources: readonly SkillDiscoverySource[]
  refresh: () => Promise<boolean>
}

export function notifyInstalledAgentSkillsRefreshed(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(INSTALLED_AGENT_SKILLS_REFRESHED_EVENT))
  }
}

export function useInstalledAgentSkill(
  skillName: string,
  options: InstalledAgentSkillOptions = {}
): InstalledAgentSkillState {
  return useInstalledAgentSkillNames([skillName], options)
}

export function useInstalledAgentSkillNames(
  skillNames: readonly string[],
  options: InstalledAgentSkillOptions = {}
): InstalledAgentSkillState {
  const t = useTranslate()
  const { enabled = true, discoveryTarget, sourceKinds, agent } = options
  const skillNamesKey = skillNames.map(normalizeSkillName).join('\n')
  const candidateSkillNames = useMemo(() => skillNamesKey.split('\n'), [skillNamesKey])
  const activeRuntimeTarget = useActiveSkillDiscoveryRuntimeTarget()
  const runtimeTarget =
    options.runtimeTarget === undefined ? activeRuntimeTarget : options.runtimeTarget
  const explicitUnscannableTarget = options.runtimeTarget === null
  const { runtimeTargetIdentity, runtimeRevisionKey, remoteHostStateKey, remoteHostDisconnected } =
    useRemoteSkillDiscoveryIdentity(runtimeTarget)
  const discoveryTargetKey = runtimeTarget
    ? getRuntimeScopedSkillDiscoveryKey(
        runtimeTarget,
        discoveryTarget,
        candidateSkillNames,
        sourceKinds,
        runtimeRevisionKey
      )
    : UNRESOLVED_RUNTIME_DISCOVERY_KEY
  const [latchedTargets, setLatchedTargets] = useState({
    key: discoveryTargetKey,
    identity: runtimeTargetIdentity,
    discoveryTarget,
    runtimeTarget
  })
  if (
    latchedTargets.key !== discoveryTargetKey ||
    latchedTargets.identity !== runtimeTargetIdentity
  ) {
    setLatchedTargets({
      key: discoveryTargetKey,
      identity: runtimeTargetIdentity,
      discoveryTarget,
      runtimeTarget
    })
  }
  const targetsMatch =
    latchedTargets.key === discoveryTargetKey && latchedTargets.identity === runtimeTargetIdentity
  const stableDiscoveryTarget = targetsMatch ? latchedTargets.discoveryTarget : discoveryTarget
  const stableRuntimeTarget = targetsMatch ? latchedTargets.runtimeTarget : runtimeTarget
  const cachedDiscovery = remoteHostDisconnected
    ? null
    : getCachedSkillDiscovery(discoveryTargetKey)
  const disconnectedError =
    enabled && remoteHostDisconnected
      ? t(
          'auto.hooks.skills.hostDisconnected',
          'Could not reach the selected host to check installed skills.'
        )
      : null
  const initialLoading =
    enabled && !remoteHostDisconnected && !explicitUnscannableTarget && !cachedDiscovery
  const [result, setResult] = useState<SkillDiscoveryResult | null>(cachedDiscovery)
  const [loading, setLoading] = useState(initialLoading)
  const [error, setError] = useState<string | null>(disconnectedError)
  const currentScopeRef = useRef({ discoveryTargetKey, runtimeTargetIdentity })
  const refreshGenerationRef = useRef(0)
  const [stateResetInput, setStateResetInput] = useState({
    discoveryTargetKey,
    enabled,
    runtimeTargetIdentity,
    remoteHostStateKey,
    explicitUnscannableTarget
  })
  const mountedRef = useMountedRef()

  useLayoutEffect(() => {
    currentScopeRef.current = { discoveryTargetKey, runtimeTargetIdentity }
  }, [discoveryTargetKey, runtimeTargetIdentity])

  let resultForRender = result
  let loadingForRender = loading
  let errorForRender = error
  if (
    stateResetInput.discoveryTargetKey !== discoveryTargetKey ||
    stateResetInput.enabled !== enabled ||
    stateResetInput.runtimeTargetIdentity !== runtimeTargetIdentity ||
    stateResetInput.remoteHostStateKey !== remoteHostStateKey ||
    stateResetInput.explicitUnscannableTarget !== explicitUnscannableTarget
  ) {
    const nextCachedDiscovery = remoteHostDisconnected
      ? null
      : getCachedSkillDiscovery(discoveryTargetKey)
    const nextLoading =
      enabled && !remoteHostDisconnected && !explicitUnscannableTarget && !nextCachedDiscovery
    setStateResetInput({
      discoveryTargetKey,
      enabled,
      runtimeTargetIdentity,
      remoteHostStateKey,
      explicitUnscannableTarget
    })
    resultForRender = nextCachedDiscovery
    loadingForRender = nextLoading
    errorForRender = disconnectedError
    setResult(nextCachedDiscovery)
    setLoading(nextLoading)
    setError(disconnectedError)
  }

  const refresh = useCallback(
    async (force = true, showLoading = true): Promise<boolean> => {
      const requestGeneration = ++refreshGenerationRef.current
      const writeIfCurrent = (write: () => void): void => {
        if (
          mountedRef.current &&
          requestGeneration === refreshGenerationRef.current &&
          currentScopeRef.current.discoveryTargetKey === discoveryTargetKey &&
          currentScopeRef.current.runtimeTargetIdentity === runtimeTargetIdentity
        ) {
          write()
        }
      }
      if (!enabled) {
        writeIfCurrent(() => setLoading(false))
        return false
      }
      if (remoteHostDisconnected) {
        writeIfCurrent(() => {
          setResult(null)
          setError(
            translate(
              'auto.hooks.skills.hostDisconnected',
              'Could not reach the selected host to check installed skills.'
            )
          )
          setLoading(false)
        })
        return false
      }
      if (!stableRuntimeTarget) {
        if (explicitUnscannableTarget) {
          writeIfCurrent(() => setLoading(false))
        }
        return false
      }
      if (showLoading) {
        writeIfCurrent(() => setLoading(true))
      }
      return runSkillDiscoveryScan({
        force,
        discoveryTarget: stableDiscoveryTarget,
        runtimeTarget: stableRuntimeTarget,
        candidateSkillNames,
        sourceKinds,
        runtimeRevisionKey,
        agent,
        writeIfCurrent,
        onResult: (next) => {
          setResult(next)
          setError(null)
        },
        onError: (message) => setError(message),
        onFinally: () => setLoading(false)
      })
    },
    [
      agent,
      candidateSkillNames,
      discoveryTargetKey,
      enabled,
      explicitUnscannableTarget,
      mountedRef,
      remoteHostDisconnected,
      runtimeRevisionKey,
      runtimeTargetIdentity,
      sourceKinds,
      stableDiscoveryTarget,
      stableRuntimeTarget
    ]
  )

  useEffect(() => {
    void refresh(false)
  }, [refresh, remoteHostStateKey])

  useInstalledAgentSkillRefreshListeners(enabled, refresh)

  const skills = useMemo(
    () => (enabled && resultForRender ? resultForRender.skills : []),
    [enabled, resultForRender]
  )
  const sources = useMemo(
    () => (enabled && resultForRender ? resultForRender.sources : []),
    [enabled, resultForRender]
  )
  const installed = useMemo(
    () =>
      enabled
        ? hasInstalledAgentSkillNamed(skills, candidateSkillNames, { sourceKinds, agent, sources })
        : false,
    [agent, candidateSkillNames, enabled, skills, sourceKinds, sources]
  )
  const settled = enabled && resultForRender !== null
  const scan: InstalledAgentSkillScan = {
    enabled,
    installed,
    settled,
    error: errorForRender,
    sources,
    sourceKinds
  }

  useEffect(() => {
    if (installed && candidateSkillNames.some(isOrchestrationSkillName)) {
      markOrchestrationSetupComplete()
    }
  }, [candidateSkillNames, installed])

  const forceRefresh = useCallback(() => refresh(true), [refresh])

  return {
    installed,
    loading: loadingForRender,
    settled,
    ...getInstalledAgentSkillVerdict(scan, t),
    skills,
    sources,
    refresh: forceRefresh
  }
}
