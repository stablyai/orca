import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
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
import {
  isRuntimeHostKnownUnreachable,
  knownUnreachableRuntimeHostError
} from '@/runtime/hosts/connections/runtime-host-connection-state'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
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
import { selectProjectSecretHostIds } from './project-secret-hosts'
import { toastFailedSecretWrite } from './failed-secret-write-toast'
import type { SecretBindingSaveInput } from './ProjectSecretBindingDialog'
import type { ProjectSecretComputer } from './remove-project-secret'

/** What the page knows of the picked computer's values. */
export type SecretValuesState = 'known' | 'loading' | 'offline' | 'unavailable'

const selectKnownUnreachable = (entry: RuntimeEnvironmentStatus | undefined): boolean =>
  isRuntimeHostKnownUnreachable(entry?.snapshot)

const NO_BINDINGS: readonly ProjectSecretBindingSummary[] = []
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
    useShallow((state) => selectProjectSecretHostIds(state, project?.id))
  )
  const hostLabels = useAppStoreFields(
    EXECUTION_HOST_LABEL_FIELDS,
    useShallow((state) => hostIds.map((id) => selectExecutionHostDisplayLabel(state, id, { t })))
  )

  const bindingTargets = useMemo<ProjectSecretComputer[]>(
    () =>
      hostIds.map((id, index) => {
        const host = parseExecutionHostId(id)
        if (host?.kind !== 'runtime') {
          return {
            id,
            label: t('settings.project.secrets.localHost', 'This device'),
            isRemote: false
          }
        }
        const label = hostLabels[index] ?? id
        const ownName = runtimeEnvironments.find((entry) => entry.id === host.environmentId)?.name
        const shared = hostLabels.filter((other) => other === label).length > 1
        return {
          id,
          label: shared && ownName && ownName !== label ? `${label} (${ownName})` : label,
          isRemote: true
        }
      }),
    [hostIds, hostLabels, runtimeEnvironments, t]
  )

  // An SSH machine keeps no secrets, so the page shows the project's first other computer.
  const activeHostId =
    parseExecutionHostId(pickedHostId)?.kind === 'ssh' ? hostIds[0]! : pickedHostId
  const activeTarget = bindingTargets.find((entry) => entry.id === activeHostId)
  const activeHostLabel = activeTarget?.label ?? activeHostId
  const activeHost = parseExecutionHostId(activeHostId)
  const offline = useRuntimeHostStatusSelector(
    activeHost?.kind === 'runtime' ? activeHost.environmentId : null,
    selectKnownUnreachable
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
    if (offline) {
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
  }, [project, activeHostId, owner, offline])

  useEffect(() => {
    void loadBindings()
  }, [loadBindings])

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
        activeTarget?.isRemote &&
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
          host: activeTarget?.isRemote ? activeHostLabel : null,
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

  const valuesState: SecretValuesState = !activeTarget
    ? 'unavailable'
    : offline
      ? 'offline'
      : typeof listed === 'string'
        ? listed
        : 'known'

  return {
    bindingTargets,
    activeTarget,
    activeHostId,
    activeHostLabel,
    yamlSecretNames,
    declarations,
    bindings: valuesState === 'known' && typeof listed !== 'string' ? listed : NO_BINDINGS,
    valuesState,
    readinessByName,
    checkingReadiness,
    checkError,
    hostUnsupported,
    isCurrent: () => currentOwner.current === owner,
    clearValueOnActiveHost,
    noteRemoved,
    saveBinding,
    checkReadiness
  }
}
