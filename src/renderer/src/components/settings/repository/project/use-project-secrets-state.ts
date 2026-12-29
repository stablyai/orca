import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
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
  const hostKey = JSON.stringify([project?.id, activeHostId])
  const connectorsKey = JSON.stringify([hostKey, project?.config?.secretConnectors])
  const [hostBindings, setHostBindings] = useState<{
    key: string
    list: ProjectSecretBindingSummary[]
  }>()
  const bindings = hostBindings?.key === hostKey ? hostBindings.list : []
  const [readinessState, setReadinessState] = useState<{
    key: string
    byName: Record<string, ProjectSecretCheckEntry>
    checking: boolean
  }>({ key: connectorsKey, byName: EMPTY_READINESS, checking: false })
  const [checkFailure, setCheckFailure] = useState<{ key: string; message: string } | null>(null)
  const [unsupportedHost, setUnsupportedHost] = useState<string | null>(null)
  const hostUnsupported = unsupportedHost === hostKey
  const checkError = checkFailure?.key === hostKey ? checkFailure.message : null
  const readinessByName =
    readinessState.key === connectorsKey ? readinessState.byName : EMPTY_READINESS
  const checkingReadiness = readinessState.key === connectorsKey && readinessState.checking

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
  const activeHostKey = useRef(hostKey)
  useLayoutEffect(() => {
    activeHostKey.current = hostKey
    bindingsSeqRef.current += 1
    readinessSeqRef.current += 1
  }, [hostKey])

  const loadBindings = useCallback(async (): Promise<void> => {
    if (!project || activeHostKey.current !== hostKey) {
      return
    }
    const seq = ++bindingsSeqRef.current
    try {
      const list = await listProjectSecretBindings(project.id, activeHostId)
      if (bindingsSeqRef.current !== seq) {
        return
      }
      setHostBindings({ key: hostKey, list })
      setUnsupportedHost((prev) => (prev === hostKey ? null : prev))
      setCheckFailure(null)
    } catch (error) {
      if (bindingsSeqRef.current !== seq) {
        return
      }
      setHostBindings({ key: hostKey, list: [] })
      if (isProjectSecretsMethodUnsupportedError(error)) {
        setUnsupportedHost(hostKey)
        setCheckFailure(null)
        return
      }
      setUnsupportedHost((prev) => (prev === hostKey ? null : prev))
      setCheckFailure({ key: hostKey, message: readIpcErrorDetail(error) ?? String(error) })
    }
  }, [project, activeHostId, hostKey])

  useEffect(() => {
    void loadBindings()
  }, [loadBindings])

  // Invalidate any in-flight readiness check whenever secret connector enablement/config changes.
  useLayoutEffect(() => {
    readinessSeqRef.current += 1
  }, [connectorsKey])

  const switchHost = (nextId: string): void => {
    const matched = bindingTargets.find((entry) => entry.id === nextId)
    if (!matched || matched.id === activeHostId) {
      return
    }
    activeHostKey.current = JSON.stringify([project?.id, matched.id])
    bindingsSeqRef.current += 1
    readinessSeqRef.current += 1
    setSelectedHostIdOverride(matched.id)
    setHostBindings(undefined)
    setReadinessState({ key: connectorsKey, byName: EMPTY_READINESS, checking: false })
    setCheckFailure(null)
  }

  const clearReadinessFor = (name: string): void => {
    if (activeHostKey.current !== hostKey) {
      return
    }
    readinessSeqRef.current += 1
    setReadinessState((prev) => {
      if (prev.key !== connectorsKey) {
        return { key: connectorsKey, byName: EMPTY_READINESS, checking: false }
      }
      const next = { ...prev.byName }
      delete next[name]
      return { ...prev, byName: next, checking: false }
    })
  }

  const clearValueOnActiveHost = async (name: string): Promise<void> => {
    if (!project) {
      return
    }
    try {
      await deleteProjectSecretBinding(project.id, name, activeHostId)
      clearReadinessFor(name)
      await loadBindings()
    } catch (error) {
      if (activeHostKey.current !== hostKey) {
        return
      }
      if (isProjectSecretsMethodUnsupportedError(error)) {
        setUnsupportedHost(hostKey)
        setCheckFailure(null)
        return
      }
      setCheckFailure({ key: hostKey, message: readIpcErrorDetail(error) ?? String(error) })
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

  const readCurrentConfig = (): ProjectConfig | undefined =>
    project
      ? (useAppStore.getState().projects.find((entry) => entry.id === project.id) ?? project).config
      : undefined

  const infisicalUpdateMessage = () =>
    t(
      'settings.project.infisical.hostUnsupported',
      'Update Orca on {{host}} to use Infisical there.',
      { host: activeHostLabel }
    )

  const syncSelectedConfig = async (
    projectId: string,
    config: ProjectConfig,
    infisical: boolean
  ) => {
    try {
      const remote = await syncProjectConfigToRemoteHost(projectId, config, activeHostId)
      return (
        !infisical ||
        !config.secretConnectors?.infisical?.enabled ||
        remote?.secretConnectors?.infisical?.enabled === true
      )
    } catch (error) {
      if (
        infisical &&
        config.secretConnectors?.infisical &&
        hasRuntimeRpcErrorCode(error, 'invalid_params') &&
        /\binfisical\b/i.test(readIpcErrorDetail(error) ?? '')
      ) {
        return false
      }
      throw error
    }
  }

  const saveBinding = async (
    input: SecretBindingSaveInput,
    configOverride?: ProjectConfig
  ): Promise<void> => {
    const latestConfig = readCurrentConfig() ?? configOverride
    const infisical = input.kind === 'infisical'
    let remoteHasInfisical = true
    let writingBinding = false
    try {
      // Sync only the selected host before saving an external reference there.
      if (
        project &&
        latestConfig &&
        activeTarget?.isRemote &&
        (input.kind === 'aws-secrets-manager' || input.kind === 'onepassword' || infisical)
      ) {
        remoteHasInfisical = await syncSelectedConfig(project.id, latestConfig, infisical)
      }
      if (remoteHasInfisical && activeHostKey.current === hostKey) {
        writingBinding = true
        await setProjectSecretBinding(input, activeHostId)
      }
    } catch (error) {
      if (activeTarget?.isRemote && isProjectSecretsMethodUnsupportedError(error)) {
        if (activeHostKey.current === hostKey) {
          setUnsupportedHost(hostKey)
        }
        throw new Error(
          t(
            'settings.project.secrets.hostUnsupported',
            'Update Orca on {{host}} to manage secrets there.',
            { host: activeHostLabel }
          )
        )
      }
      if (infisical) {
        if (
          activeTarget?.isRemote &&
          writingBinding &&
          hasRuntimeRpcErrorCode(error, 'invalid_params')
        ) {
          throw new Error(infisicalUpdateMessage())
        }
        throw new Error(
          t(
            'settings.project.infisical.bindingSaveFailed',
            'Could not save the Infisical binding on {{host}}. Check the provider settings and try again.',
            { host: activeHostLabel }
          )
        )
      }
      throw error
    }
    if (!remoteHasInfisical) {
      throw new Error(infisicalUpdateMessage())
    }
    clearReadinessFor(input.name)
    await loadBindings()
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
    setCheckFailure(null)
    const config = readCurrentConfig()
    const infisical =
      config?.secretConnectors?.infisical?.enabled ||
      bindings.some((binding) => binding.kind === 'infisical')
    const runCheck = async () => {
      if (activeTarget?.isRemote && infisical) {
        if (!(await syncSelectedConfig(project.id, config ?? {}, true))) {
          return null
        }
        if (readinessSeqRef.current !== seq) {
          return null
        }
      }
      return checkProjectSecretsReadiness(
        { projectId: project.id, declarations, fresh: true },
        activeHostId
      )
    }
    void runCheck().then(
      (result) => {
        if (readinessSeqRef.current !== seq) {
          return
        }
        if (!result) {
          setCheckFailure({ key: hostKey, message: infisicalUpdateMessage() })
          setReadinessState({ key: requestKey, byName: EMPTY_READINESS, checking: false })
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
        if (activeTarget?.isRemote && isProjectSecretsMethodUnsupportedError(error)) {
          setUnsupportedHost(hostKey)
          setCheckFailure(null)
        } else if (infisical) {
          setCheckFailure({
            key: hostKey,
            message: t(
              'settings.project.infisical.checkFailed',
              'Could not check Infisical on {{host}}. Check the provider settings and try again.',
              { host: activeHostLabel }
            )
          })
        } else {
          setCheckFailure({ key: hostKey, message: readIpcErrorDetail(error) ?? String(error) })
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
