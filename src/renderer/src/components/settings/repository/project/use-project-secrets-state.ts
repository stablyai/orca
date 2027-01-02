import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type {
  Project,
  ProjectConfig,
  ProjectSecretDeclaration
} from '#shared/project/project-types'
import type {
  ProjectSecretBindingSummary,
  ProjectSecretCheckEntry
} from '#shared/project/secrets/project-secret-types'
import type { OrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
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
import { toastFailedSecretWrite } from './failed-secret-write-toast'
import type { SecretBindingSaveInput } from './ProjectSecretBindingDialog'

type SecretBindingTarget = {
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
  const projectId = project?.id
  const owner = JSON.stringify([projectId, activeHostId])
  const currentOwner = useRef<string | null>(null)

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

  useLayoutEffect(() => {
    currentOwner.current = owner
    setBindings([])
    setReadinessState((prev) => ({ ...prev, byName: EMPTY_READINESS, checking: false }))
    setCheckError(null)
    return () => {
      currentOwner.current = null
      bindingsSeqRef.current += 1
      readinessSeqRef.current += 1
    }
  }, [owner])

  const loadBindings = useCallback(async (): Promise<void> => {
    if (!project || currentOwner.current !== owner) {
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
      if (isProjectSecretsMethodUnsupportedError(error)) {
        setUnsupportedHostId(activeHostId)
        setCheckError(null)
        return
      }
      setUnsupportedHostId((prev) => (prev === activeHostId ? null : prev))
      setCheckError(readIpcErrorDetail(error) ?? String(error))
    }
  }, [project, activeHostId, owner])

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
    setSelectedHostIdOverride(matched.id)
  }

  const clearReadinessFor = (name: string): void => {
    if (currentOwner.current !== owner) {
      return
    }
    setReadinessState((prev) => {
      const next = { ...prev.byName }
      delete next[name]
      return { ...prev, byName: next }
    })
  }

  const clearValueOnActiveHost = async (name: string): Promise<void> => {
    if (!project) {
      return
    }
    const progress = { sent: false }
    try {
      await deleteProjectSecretBinding(project.id, name, activeHostId, () => {
        progress.sent = true
      })
      clearReadinessFor(name)
      await loadBindings()
    } catch (error) {
      if (currentOwner.current !== owner) {
        toastFailedSecretWrite(t, error, {
          action: 'clear',
          name,
          host: activeTarget?.isRemote ? activeHostLabel : null,
          sent: progress.sent
        })
        return
      }
      if (isProjectSecretsMethodUnsupportedError(error)) {
        setUnsupportedHostId(activeHostId)
        setCheckError(null)
        return
      }
      setCheckError(readIpcErrorDetail(error) ?? String(error))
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
    clearReadinessFor(name)
    await loadBindings()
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
    const progress = { sent: false }
    const toastIfLeft = (error: unknown): void => {
      if (currentOwner.current === owner) {
        return
      }
      const connectors = useAppStore.getState().projects.find((entry) => entry.id === projectId)
        ?.config?.secretConnectors
      const missingProvider =
        input.kind === 'aws-secrets-manager' && !connectors?.awsSecretsManager?.enabled
          ? 'aws'
          : input.kind === 'onepassword' && !connectors?.onepassword?.enabled
            ? 'onepassword'
            : null
      toastFailedSecretWrite(t, error, {
        action: 'save',
        name: input.name,
        host: activeTarget?.isRemote ? activeHostLabel : null,
        sent: progress.sent,
        missingProvider,
        secretValue: input.kind === 'host-vault' ? input.literalValue : undefined
      })
    }
    // Push the latest config only to the target host so external-provider binding sees connectors without clobbering sibling hosts.
    if (
      project &&
      latestConfig &&
      activeTarget?.isRemote &&
      (input.kind === 'aws-secrets-manager' || input.kind === 'onepassword')
    ) {
      await syncProjectConfigToRemoteHost(project.id, latestConfig, activeHostId).catch((error) => {
        toastIfLeft(error)
        throw error
      })
    }
    try {
      await setProjectSecretBinding(input, activeHostId, () => {
        progress.sent = true
      })
    } catch (error) {
      toastIfLeft(error)
      if (isProjectSecretsMethodUnsupportedError(error)) {
        if (currentOwner.current === owner) {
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
    clearReadinessFor(input.name)
    await loadBindings()
  }

  const checkReadiness = (): void => {
    if (!project || currentOwner.current !== owner) {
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
        const next: Record<string, ProjectSecretCheckEntry> = {}
        for (const entry of result.entries) {
          next[entry.name] = entry
        }
        setReadinessState({ key: requestKey, byName: next, checking: false })
      },
      (error) => {
        if (readinessSeqRef.current !== seq) {
          return
        }
        if (isProjectSecretsMethodUnsupportedError(error)) {
          setUnsupportedHostId(activeHostId)
          setCheckError(null)
        } else {
          setCheckError(readIpcErrorDetail(error) ?? String(error))
        }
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
