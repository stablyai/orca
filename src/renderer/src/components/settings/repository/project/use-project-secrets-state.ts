import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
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
import { useShallow } from '@/store/shallow'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { knownUnreachableRuntimeHostError } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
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
import {
  isProjectSecretHostOffline,
  selectProjectSecretHostIds,
  type ProjectSecretComputer
} from './project-secret-hosts'
import { toastFailedSecretWrite } from './failed-secret-write-toast'
import type { SecretBindingSaveInput } from './ProjectSecretBindingDialog'

/** What the page knows of the picked computer's values. */
export type SecretValuesState = 'known' | 'loading' | 'offline' | 'unavailable'

const NO_BINDINGS: readonly ProjectSecretBindingSummary[] = []
/** Names here don't follow server status, which changes far more often. */
const NO_STATUS = {
  runtimeStatusByEnvironmentId: new Map(),
  sshTargetLabels: new Map(),
  removedSshTargetLabels: new Map(),
  sshStateByEnvironment: new Map()
}
const EMPTY_READINESS: Record<string, ProjectSecretCheckEntry> = {}

export function useProjectSecretsState(
  project: Project | null,
  yamlHooks: OrcaHooks | null,
  pickedHostId: ExecutionHostId
) {
  const t = useTranslate()
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const [listed, setListed] = useState<ProjectSecretBindingSummary[] | 'loading' | 'unavailable'>(
    'loading'
  )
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

  const hostIds = useAppStoreFields(
    ['repos', 'projects', 'projectHostSetups'],
    useShallow((state) => selectProjectSecretHostIds(state, project?.id, pickedHostId))
  )
  const hostLabels = useAppStoreFields(
    ['settings', 'runtimeEnvironments'],
    useShallow((state) =>
      hostIds.map((id) =>
        id === LOCAL_EXECUTION_HOST_ID
          ? t('settings.project.secrets.localHost', 'This device')
          : selectExecutionHostDisplayLabel({ ...NO_STATUS, ...state }, id, { t })
      )
    )
  )

  const bindingTargets = useMemo<ProjectSecretComputer[]>(
    () =>
      hostIds.map((id, index) => {
        const label = hostLabels[index] ?? id
        const ownName = runtimeEnvironments.find((e) => toRuntimeExecutionHostId(e.id) === id)?.name
        const shared = hostLabels.filter((other) => other === label).length > 1
        return {
          id,
          label: shared && ownName && ownName !== label ? `${label} (${ownName})` : label
        }
      }),
    [hostIds, hostLabels, runtimeEnvironments]
  )

  // An SSH machine keeps no secrets, so the page shows the project's first other computer.
  const activeHostId =
    parseExecutionHostId(pickedHostId)?.kind === 'ssh' ? hostIds[0]! : pickedHostId
  const activeTarget = bindingTargets.find((entry) => entry.id === activeHostId)
  const activeHostLabel = activeTarget?.label ?? activeHostId
  const activeHost = parseExecutionHostId(activeHostId)
  const hostName = activeHost?.kind === 'runtime' ? activeHostLabel : null
  const offline = useRuntimeHostStatusSelector(
    activeHost?.kind === 'runtime' ? activeHost.environmentId : null,
    () => isProjectSecretHostOffline(activeHostId)
  )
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

  // A question about a removal holds only while none of what it was built from is replaced.
  const asked = [project, yamlHooks, bindingTargets]
  const latest = useRef(asked)
  useLayoutEffect(() => {
    latest.current = asked
  })

  const bindingsSeqRef = useRef(0)
  const readinessSeqRef = useRef(0)

  useLayoutEffect(() => {
    currentOwner.current = owner
    setListed('loading')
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
    // Read now: a save can outlast a reconnect.
    if (isProjectSecretHostOffline(activeHostId)) {
      setListed('loading')
      setCheckError(knownUnreachableRuntimeHostError('project.listSecretBindings').message)
      return
    }
    try {
      const list = await listProjectSecretBindings(project.id, activeHostId)
      if (bindingsSeqRef.current !== seq) {
        return
      }
      setListed(list)
      setUnsupportedHostId((prev) => (prev === activeHostId ? null : prev))
      setCheckError(null)
    } catch (error) {
      if (bindingsSeqRef.current !== seq) {
        return
      }
      if (isProjectSecretsMethodUnsupportedError(error)) {
        setListed([])
        setUnsupportedHostId(activeHostId)
        setCheckError(null)
        return
      }
      setListed('unavailable')
      setUnsupportedHostId((prev) => (prev === activeHostId ? null : prev))
      setCheckError(readIpcErrorDetail(error) ?? String(error))
    }
  }, [project, activeHostId, owner])

  useEffect(() => {
    void loadBindings()
  }, [loadBindings, offline])

  // Invalidate any in-flight readiness check whenever secret connector enablement/config changes.
  useEffect(() => {
    readinessSeqRef.current += 1
  }, [connectorsKey])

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
          host: hostName,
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

  const noteRemoved = (name: string): void => {
    clearReadinessFor(name)
    void loadBindings()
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
    try {
      // Push the latest config only to the target host so external-provider binding sees connectors without clobbering sibling hosts.
      if (
        project &&
        latestConfig &&
        hostName !== null &&
        (input.kind === 'aws-secrets-manager' || input.kind === 'onepassword')
      ) {
        await syncProjectConfigToRemoteHost(project.id, latestConfig, activeHostId)
      }
      await setProjectSecretBinding(input, activeHostId, () => {
        progress.sent = true
      })
    } catch (error) {
      const left = currentOwner.current !== owner
      if (left) {
        toastFailedSecretWrite(t, error, {
          action: 'save',
          name: input.name,
          host: hostName,
          sent: progress.sent,
          secretValue: input.kind === 'host-vault' ? input.literalValue : undefined
        })
      }
      if (isProjectSecretsMethodUnsupportedError(error)) {
        if (!left) {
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

  const valuesState: SecretValuesState = offline
    ? 'offline'
    : typeof listed === 'string'
      ? listed
      : 'known'

  return {
    bindingTargets,
    activeTarget,
    activeHostId,
    activeHostLabel,
    hostName,
    yamlSecretNames,
    declarations,
    bindings: valuesState === 'known' && typeof listed !== 'string' ? listed : NO_BINDINGS,
    valuesState,
    readinessByName,
    checkingReadiness,
    checkError,
    hostUnsupported,
    isCurrent: () =>
      currentOwner.current === owner && asked.every((part, i) => part === latest.current[i]),
    clearValueOnActiveHost,
    noteRemoved,
    saveBinding,
    checkReadiness
  }
}

export type ProjectSecretsState = ReturnType<typeof useProjectSecretsState>
