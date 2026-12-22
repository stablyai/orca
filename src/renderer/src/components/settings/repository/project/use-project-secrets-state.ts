import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type {
  Project,
  ProjectConfig,
  ProjectSecretDeclaration
} from '../../../../../../shared/project/project-types'
import type {
  ProjectSecretBindingSummary,
  ProjectSecretCheckEntry
} from '../../../../../../shared/project/secrets/project-secret-types'
import type { OrcaHooks } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  checkProjectSecretsReadiness,
  deleteProjectSecretBinding,
  isProjectSecretsMethodUnsupportedError,
  listProjectSecretBindings,
  setProjectSecretBinding,
  syncProjectConfigToRemoteHost
} from '@/lib/project-secrets/project-secret-host-client'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { SecretBindingSaveInput } from './ProjectSecretBindingDialog'

export type SecretBindingTarget = {
  id: ExecutionHostId
  label: string
  isRemote: boolean
}

const EMPTY_READINESS: Record<string, ProjectSecretCheckEntry> = {}

export function useProjectSecretsState(project: Project | null, yamlHooks: OrcaHooks | null) {
  const t = useTranslate()
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const [selectedHostIdOverride, setSelectedHostIdOverride] = useState<ExecutionHostId | null>(null)
  const [bindings, setBindings] = useState<ProjectSecretBindingSummary[]>([])
  const connectorsKey = JSON.stringify(project?.config?.secretConnectors ?? null)
  const [readinessState, setReadinessState] = useState<{
    key: string
    byName: Record<string, ProjectSecretCheckEntry>
    checking: boolean
  }>({ key: connectorsKey, byName: EMPTY_READINESS, checking: false })
  const [checkError, setCheckError] = useState<string | null>(null)
  const readinessByName =
    readinessState.key === connectorsKey ? readinessState.byName : EMPTY_READINESS
  const checkingReadiness = readinessState.key === connectorsKey && readinessState.checking
  const [unsupportedHostId, setUnsupportedHostId] = useState<ExecutionHostId | null>(null)

  const bindingTargets = useMemo<SecretBindingTarget[]>(() => {
    if (!project) {
      return []
    }
    const seen = new Set<ExecutionHostId>()
    const targets: SecretBindingTarget[] = []
    for (const setup of projectHostSetups) {
      if (setup.projectId !== project.id || seen.has(setup.hostId)) {
        continue
      }
      const parsed = parseExecutionHostId(setup.hostId)
      if (parsed?.kind === 'ssh') {
        continue
      }
      seen.add(setup.hostId)
      const isRemote = parsed?.kind === 'runtime'
      const env = isRemote
        ? runtimeEnvironments.find((entry) => entry.id === parsed.environmentId)
        : null
      targets.push({
        id: setup.hostId,
        label: isRemote
          ? (env?.name ?? parsed.environmentId)
          : t('settings.project.secrets.localHost', 'This device'),
        isRemote
      })
    }
    if (targets.length === 0) {
      targets.push({
        id: LOCAL_EXECUTION_HOST_ID,
        label: t('settings.project.secrets.localHost', 'This device'),
        isRemote: false
      })
    }
    return targets
  }, [project, projectHostSetups, runtimeEnvironments, t])

  const activeTarget =
    bindingTargets.find((entry) => entry.id === selectedHostIdOverride) ?? bindingTargets[0]
  const activeHostId = activeTarget?.id ?? LOCAL_EXECUTION_HOST_ID
  const activeHostLabel =
    activeTarget?.label ?? t('settings.project.secrets.localHost', 'This device')
  const hostUnsupported = unsupportedHostId === activeHostId

  const yamlSecretNames = useMemo(
    () => new Set((yamlHooks?.secrets ?? []).map((decl) => decl.name)),
    [yamlHooks?.secrets]
  )

  const declarations = useMemo<ProjectSecretDeclaration[]>(() => {
    const map = new Map<string, ProjectSecretDeclaration>()
    for (const decl of yamlHooks?.secrets ?? []) {
      map.set(decl.name, decl)
    }
    for (const decl of project?.config?.secretDeclarations ?? []) {
      map.set(decl.name, decl)
    }
    return [...map.values()]
  }, [project?.config?.secretDeclarations, yamlHooks?.secrets])

  const bindingsSeqRef = useRef(0)
  const readinessSeqRef = useRef(0)

  const reportHostError = useCallback(
    (error: unknown) => {
      const unsupported = isProjectSecretsMethodUnsupportedError(error)
      setUnsupportedHostId(unsupported ? activeHostId : null)
      setCheckError(unsupported ? null : (readIpcErrorDetail(error) ?? String(error)))
    },
    [activeHostId]
  )

  const loadBindings = useCallback(async (): Promise<void> => {
    if (!project) {
      return
    }
    const seq = ++bindingsSeqRef.current
    try {
      const list = await listProjectSecretBindings(project.id, activeHostId)
      if (bindingsSeqRef.current !== seq) {
        return
      }
      setBindings(list)
      setUnsupportedHostId((prev) => (prev === activeHostId ? null : prev))
      setCheckError(null)
    } catch (error) {
      if (bindingsSeqRef.current !== seq) {
        return
      }
      setBindings([])
      reportHostError(error)
    }
  }, [project, activeHostId, reportHostError])

  useEffect(() => {
    void loadBindings()
  }, [loadBindings])

  // Invalidate any in-flight readiness check whenever secret connector enablement/config changes.
  useEffect(() => {
    readinessSeqRef.current += 1
  }, [connectorsKey])

  const switchHost = (nextId: string): void => {
    const matched = bindingTargets.find((entry) => entry.id === nextId)
    if (!matched) {
      return
    }
    readinessSeqRef.current += 1
    bindingsSeqRef.current += 1
    setSelectedHostIdOverride(matched.id)
    setBindings([])
    setReadinessState({ key: connectorsKey, byName: EMPTY_READINESS, checking: false })
    setCheckError(null)
  }

  const isActive = useLatestHandler(
    (projectId: string, hostId: ExecutionHostId) =>
      project?.id === projectId && activeHostId === hostId
  )

  const refreshAfterChange = useLatestHandler(
    async (projectId: string, name: string, hosts: ExecutionHostId[]) => {
      if (project?.id !== projectId || !hosts.includes(activeHostId)) {
        return
      }
      readinessSeqRef.current += 1
      setReadinessState((prev) => {
        const next = { ...(prev.key === connectorsKey ? prev.byName : EMPTY_READINESS) }
        delete next[name]
        return { key: connectorsKey, byName: next, checking: false }
      })
      await loadBindings()
    }
  )

  const clearValueOnActiveHost = async (name: string): Promise<void> => {
    if (!project) {
      return
    }
    try {
      await deleteProjectSecretBinding(project.id, name, activeHostId)
      await refreshAfterChange(project.id, name, [activeHostId])
    } catch (error) {
      if (isActive(project.id, activeHostId)) {
        reportHostError(error)
      }
    }
  }

  const clearValueOnAllHosts = async (name: string): Promise<string[]> => {
    if (!project) {
      return []
    }
    const results = await Promise.allSettled(
      bindingTargets.map((target) => deleteProjectSecretBinding(project.id, name, target.id))
    )
    const failedHosts: string[] = []
    for (let i = 0; i < results.length; i++) {
      const result = results[i]
      if (result?.status === 'rejected' && !isProjectSecretsMethodUnsupportedError(result.reason)) {
        failedHosts.push(bindingTargets[i]?.label ?? bindingTargets[i]?.id ?? 'unknown')
      }
    }
    await refreshAfterChange(
      project.id,
      name,
      bindingTargets.map((target) => target.id)
    )
    return failedHosts
  }

  const saveBinding = async (
    input: SecretBindingSaveInput,
    configOverride?: ProjectConfig
  ): Promise<void> => {
    const latestConfig =
      configOverride ??
      (project
        ? useAppStore.getState().projects.find((entry) => entry.id === project.id)?.config
        : undefined) ??
      project?.config
    // Push the latest config only to the target host so external-provider binding sees connectors without clobbering sibling hosts.
    if (
      project &&
      latestConfig &&
      activeTarget?.isRemote &&
      (input.kind === 'aws-secrets-manager' || input.kind === 'onepassword')
    ) {
      await syncProjectConfigToRemoteHost(project.id, latestConfig, activeHostId)
    }
    try {
      await setProjectSecretBinding(input, activeHostId)
    } catch (error) {
      if (isProjectSecretsMethodUnsupportedError(error)) {
        if (isActive(input.projectId, activeHostId)) {
          setUnsupportedHostId(activeHostId)
        }
        throw new Error(
          t(
            'settings.project.secrets.hostUnsupported',
            'Update Orca on {{host}} to manage secrets there.',
            { host: activeHostLabel }
          )
        )
      }
      throw error
    }
    await refreshAfterChange(input.projectId, input.name, [activeHostId])
  }

  const checkReadiness = (): void => {
    if (!project) {
      return
    }
    const seq = ++readinessSeqRef.current
    const requestKey = connectorsKey
    setReadinessState((prev) => ({
      key: requestKey,
      byName: prev.key === requestKey ? prev.byName : EMPTY_READINESS,
      checking: true
    }))
    setCheckError(null)
    void checkProjectSecretsReadiness(
      { projectId: project.id, declarations, fresh: true },
      activeHostId
    ).then(
      (result) => {
        if (readinessSeqRef.current !== seq) {
          return
        }
        const next = Object.fromEntries(result.entries.map((entry) => [entry.name, entry]))
        setReadinessState({ key: requestKey, byName: next, checking: false })
      },
      (error) => {
        if (readinessSeqRef.current !== seq) {
          return
        }
        reportHostError(error)
        setReadinessState((prev) => (prev.key === requestKey ? { ...prev, checking: false } : prev))
      }
    )
  }

  return {
    bindingTargets,
    activeTarget,
    activeHostId,
    activeHostLabel,
    yamlSecretNames,
    declarations,
    bindings,
    readinessByName,
    checkingReadiness,
    checkError,
    hostUnsupported,
    switchHost,
    clearValueOnActiveHost,
    clearValueOnAllHosts,
    saveBinding,
    checkReadiness
  }
}
