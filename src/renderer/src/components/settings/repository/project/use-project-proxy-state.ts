import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Project } from '#shared/project/project-types'
import type { ProjectProxySettings } from '#shared/network/project-proxy'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getProjectProxySettings,
  isProjectProxyMethodUnsupportedError,
  setProjectProxySettings
} from '@/lib/project-proxy/project-proxy-host-client'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export type ProjectProxyTarget = {
  id: ExecutionHostId
  label: string
  isRemote: boolean
}

export function useProjectProxyState(project: Project | null) {
  const t = useTranslate()
  const projectHostSetups = useAppStoreKey('projectHostSetups')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const [selectedHostIdOverride, setSelectedHostIdOverride] = useState<ExecutionHostId | null>(null)
  const [saved, setSaved] = useState<ProjectProxySettings | null>(null)
  const [urlDraft, setUrlDraft] = useState('')
  const [bypassDraft, setBypassDraft] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [unsupportedHostId, setUnsupportedHostId] = useState<ExecutionHostId | null>(null)
  const seqRef = useRef(0)
  const urlDraftRef = useRef('')
  const bypassDraftRef = useRef('')

  const targets = useMemo<ProjectProxyTarget[]>(() => {
    if (!project) {
      return []
    }
    const seen = new Set<ExecutionHostId>()
    const list: ProjectProxyTarget[] = []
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
      list.push({
        id: setup.hostId,
        label: isRemote
          ? (env?.name ?? parsed.environmentId)
          : t('settings.project.secrets.localHost', 'This device'),
        isRemote
      })
    }
    if (list.length === 0) {
      list.push({
        id: LOCAL_EXECUTION_HOST_ID,
        label: t('settings.project.secrets.localHost', 'This device'),
        isRemote: false
      })
    }
    return list
  }, [project, projectHostSetups, runtimeEnvironments, t])

  const activeTarget = targets.find((entry) => entry.id === selectedHostIdOverride) ?? targets[0]
  const activeHostId = activeTarget?.id ?? LOCAL_EXECUTION_HOST_ID
  const activeHostLabel =
    activeTarget?.label ?? t('settings.project.secrets.localHost', 'This device')
  const hostUnsupported = unsupportedHostId === activeHostId

  // 异步完成时用来确认结果仍属于当前项目与主机，避免旧请求覆盖新选择。
  const activeIdentityRef = useRef<{ projectId: string | null; hostId: ExecutionHostId }>({
    projectId: project?.id ?? null,
    hostId: activeHostId
  })
  activeIdentityRef.current = { projectId: project?.id ?? null, hostId: activeHostId }

  const applyLoaded = useCallback((settings: ProjectProxySettings | null): void => {
    const url = settings?.httpProxyUrl ?? ''
    const bypass = settings?.httpProxyBypassRules ?? ''
    urlDraftRef.current = url
    bypassDraftRef.current = bypass
    setSaved(settings)
    setUrlDraft(url)
    setBypassDraft(bypass)
  }, [])

  const updateUrlDraft = useCallback((value: string): void => {
    urlDraftRef.current = value
    setUrlDraft(value)
  }, [])

  const updateBypassDraft = useCallback((value: string): void => {
    bypassDraftRef.current = value
    setBypassDraft(value)
  }, [])

  const load = useCallback(async (): Promise<void> => {
    if (!project) {
      return
    }
    const seq = ++seqRef.current
    setLoading(true)
    setSaving(false)
    setLoadError(null)
    setSaveError(null)
    try {
      const settings = await getProjectProxySettings(project.id, activeHostId)
      if (seqRef.current !== seq) {
        return
      }
      applyLoaded(settings)
      setUnsupportedHostId((prev) => (prev === activeHostId ? null : prev))
    } catch (error) {
      if (seqRef.current !== seq) {
        return
      }
      applyLoaded(null)
      if (isProjectProxyMethodUnsupportedError(error)) {
        setUnsupportedHostId(activeHostId)
      } else {
        setUnsupportedHostId((prev) => (prev === activeHostId ? null : prev))
        setLoadError(readIpcErrorDetail(error) ?? String(error))
      }
    } finally {
      if (seqRef.current === seq) {
        setLoading(false)
      }
    }
  }, [project, activeHostId, applyLoaded])

  useEffect(() => {
    void load()
  }, [load])

  const switchHost = (nextId: string): void => {
    const matched = targets.find((entry) => entry.id === nextId)
    if (!matched) {
      return
    }
    seqRef.current += 1
    setSelectedHostIdOverride(matched.id)
    applyLoaded(null)
    setLoadError(null)
    setSaveError(null)
    setLoading(false)
    setSaving(false)
  }

  /** Saves the draft; an empty URL clears the project override so the project inherits the global proxy.
   * Returns null when the host does not support project proxies; otherwise `{ settings }` (null = cleared). */
  const save = async (input: {
    httpProxyUrl: string
    httpProxyBypassRules: string
  }): Promise<{ settings: ProjectProxySettings | null } | null> => {
    if (!project) {
      return null
    }
    const projectId = project.id
    const hostId = activeHostId
    const submittedUrl = urlDraftRef.current
    const submittedBypass = bypassDraftRef.current
    const isCurrent = (): boolean =>
      activeIdentityRef.current.projectId === projectId &&
      activeIdentityRef.current.hostId === hostId
    setSaving(true)
    setSaveError(null)
    try {
      const settings = await setProjectProxySettings(projectId, input, hostId)
      if (!isCurrent()) {
        return null
      }
      if (urlDraftRef.current === submittedUrl && bypassDraftRef.current === submittedBypass) {
        applyLoaded(settings)
      } else {
        // 保存期间用户继续编辑了草稿：只更新已保存值，不覆盖新输入。
        setSaved(settings)
      }
      setUnsupportedHostId((prev) => (prev === hostId ? null : prev))
      return { settings }
    } catch (error) {
      if (!isCurrent()) {
        return null
      }
      if (isProjectProxyMethodUnsupportedError(error)) {
        setUnsupportedHostId(hostId)
        return null
      }
      const detail = readIpcErrorDetail(error) ?? String(error)
      setSaveError(detail)
      throw error
    } finally {
      if (isCurrent()) {
        setSaving(false)
      }
    }
  }

  return {
    targets,
    activeTarget,
    activeHostId,
    activeHostLabel,
    hostUnsupported,
    saved,
    urlDraft,
    setUrlDraft: updateUrlDraft,
    bypassDraft,
    setBypassDraft: updateBypassDraft,
    loading,
    saving,
    loadError,
    saveError,
    setSaveError,
    switchHost,
    reload: load,
    save
  }
}
