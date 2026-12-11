// A project's Orca Cloud host for Project Settings: availability, link status and the write-only
// variables view. Values typed here go straight to main and are dropped from state after the call.
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  OrcaCloudProjectError,
  OrcaCloudProjectResult,
  OrcaCloudProjectStatus,
  OrcaCloudProjectVariables,
  OrcaCloudVariableTarget
} from '../../../../../../../shared/hosted-sandbox/cloud-project-api'
import type { Project } from '../../../../../../../shared/project/project-types'

let availability: Promise<boolean> | null = null

/** Null until main answers. False hides the Orca Cloud host and keeps today's behaviour. */
export function useOrcaCloudProjectsAvailable(): boolean | null {
  const [available, setAvailable] = useState<boolean | null>(null)
  useEffect(() => {
    let disposed = false
    const api = window.api?.orcaCloudProjects
    if (!api) {
      setAvailable(false)
      return
    }
    availability ??= api.isAvailable().catch(() => false)
    void availability.then((value) => {
      if (!value) {
        // Signed out or offline now: ask again next time instead of hiding it for the session.
        availability = null
      }
      if (!disposed) {
        setAvailable(value)
      }
    })
    return () => {
      disposed = true
    }
  }, [])
  return available
}

type Busy = 'link' | 'unlink' | 'sync' | `set:${string}` | `remove:${string}` | null

export type OrcaCloudProjectHost = {
  status: OrcaCloudProjectStatus | null
  variables: OrcaCloudProjectVariables | null
  error: OrcaCloudProjectError | null
  busy: Busy
  link: () => Promise<void>
  unlink: () => Promise<void>
  sync: () => Promise<void>
  /** Project scope unless `target` names another. */
  setVariable: (
    name: string,
    value: string,
    target?: OrcaCloudVariableTarget
  ) => Promise<OrcaCloudProjectError | null>
  removeVariable: (name: string, target?: OrcaCloudVariableTarget) => Promise<void>
}

/** Busy key for one name in one scope, so a row knows which of its buttons is working. */
export function variableBusyKey(
  verb: 'set' | 'remove',
  name: string,
  target?: OrcaCloudVariableTarget
): Exclude<Busy, null> {
  return `${verb}:${target?.scope ?? 'project'}:${name}`
}

// Main syncs a linked project about 1.5 s after an edit; read the status once that has settled.
const REFRESH_AFTER_EDIT_MS = 2_500

export function useOrcaCloudProjectHost(project: Project): OrcaCloudProjectHost {
  const api = window.api?.orcaCloudProjects
  const projectId = project.id
  const [status, setStatus] = useState<OrcaCloudProjectStatus | null>(null)
  const [variables, setVariables] = useState<OrcaCloudProjectVariables | null>(null)
  const [error, setError] = useState<OrcaCloudProjectError | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const generation = useRef(0)

  const applyStatus = useCallback(
    async (answer: OrcaCloudProjectResult<OrcaCloudProjectStatus> | undefined): Promise<void> => {
      if (!answer) {
        return
      }
      if (!answer.ok) {
        setError(answer.error)
        return
      }
      setError(null)
      setStatus(answer.data)
      if (answer.data.state === 'linked' && api) {
        const read = await api.variables(projectId)
        setVariables(read.ok ? read.data : null)
        if (!read.ok) {
          setError(read.error)
        }
      } else {
        setVariables(null)
      }
    },
    [api, projectId]
  )

  const refresh = useCallback(async (): Promise<void> => {
    const mine = ++generation.current
    const answer = await api?.status(projectId)
    if (mine === generation.current) {
      await applyStatus(answer)
    }
  }, [api, applyStatus, projectId])

  // Re-read when the project's repos, variables, declarations or link change.
  const fingerprint = JSON.stringify([
    project.members,
    project.sourceRepoIds,
    project.config?.envVars,
    project.config?.secretDeclarations,
    project.cloudTarget
  ])
  const firstRead = useRef(true)
  useEffect(() => {
    const delay = firstRead.current ? 0 : REFRESH_AFTER_EDIT_MS
    firstRead.current = false
    const timer = setTimeout(() => void refresh(), delay)
    return () => clearTimeout(timer)
  }, [fingerprint, refresh])

  const run = useCallback(
    async (
      label: Exclude<Busy, null>,
      work: () => Promise<OrcaCloudProjectResult<OrcaCloudProjectStatus>> | undefined
    ): Promise<void> => {
      setBusy(label)
      try {
        generation.current++
        await applyStatus(await work())
      } finally {
        setBusy(null)
      }
    },
    [applyStatus]
  )

  return {
    status,
    variables,
    error,
    busy,
    link: () => run('link', () => api?.link(projectId)),
    unlink: () => run('unlink', () => api?.unlink(projectId)),
    sync: () => run('sync', () => api?.sync(projectId)),
    setVariable: async (name, value, target) => {
      setBusy(variableBusyKey('set', name, target))
      try {
        const answer = await api?.setVariable(projectId, name, value, target)
        if (answer && !answer.ok) {
          return answer.error
        }
        await refresh()
        return null
      } finally {
        setBusy(null)
      }
    },
    removeVariable: async (name, target) => {
      setBusy(variableBusyKey('remove', name, target))
      try {
        const answer = await api?.removeVariable(projectId, name, target)
        if (answer && !answer.ok) {
          setError(answer.error)
        }
        await refresh()
      } finally {
        setBusy(null)
      }
    }
  }
}
