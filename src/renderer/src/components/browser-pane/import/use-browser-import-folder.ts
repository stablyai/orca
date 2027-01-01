import { useCallback, useEffect, useRef, useState } from 'react'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { useMountedRef } from '@/hooks/useMountedRef'
import type { BrowserImportSourceOption } from '@/lib/browser/cookies/browser-data-import-model'
import type {
  BrowserImportFolderChoice,
  BrowserImportFolderProfile,
  BrowserImportSourcesApi
} from '#shared/browser/import/browser-data-import-types'

type Choice = Extract<BrowserImportFolderChoice, { status: 'selected' }>
type FolderError = Exclude<BrowserImportFolderChoice['status'], 'selected' | 'canceled'>

export function useBrowserImportFolder(
  api: BrowserImportSourcesApi | undefined,
  profileId: string,
  onBrowse?: () => void
) {
  const mounted = useMountedRef()
  const [choice, setChoice] = useState<Choice | null>(null)
  const [path, setPath] = useState('')
  const [error, setError] = useState<FolderError | null>(null)
  const [pending, setPending] = useState<'browse' | 'path' | null>(null)
  const requestId = useRef<string | null>(null)
  const grant = useRef<string | null>(null)

  const cancelPending = useCallback(() => {
    if (requestId.current) {
      void api?.release(requestId.current).catch(() => {})
      requestId.current = null
      setPending(null)
    }
  }, [api])

  const release = useCallback(() => {
    cancelPending()
    if (grant.current) {
      void api?.release(grant.current).catch(() => {})
      grant.current = null
    }
  }, [api, cancelPending])

  useEffect(() => release, [release])

  function edit(value: string) {
    release()
    setChoice(null)
    setError(null)
    setPath(value)
  }

  async function choose(
    value: string | undefined,
    select: (option: BrowserImportSourceOption) => void
  ) {
    if (!api) {
      return
    }
    const request = createNonSecureContextUuid()
    requestId.current = request
    if (value === undefined) {
      onBrowse?.()
    }
    setPending(value === undefined ? 'browse' : 'path')
    setError(null)
    const result = await api
      .chooseFolder(profileId, value, request)
      .catch(() => ({ status: 'unreadable' as const }))
    if (!mounted.current || requestId.current !== request) {
      if (result.status === 'selected') {
        void api.release(result.profiles[0].id).catch(() => {})
      }
      return
    }
    requestId.current = null
    setPending(null)
    if (result.status === 'canceled') {
      return
    }
    if (result.status !== 'selected') {
      edit(value ?? path)
      setError(result.status)
      return
    }
    grant.current = result.profiles[0].id
    setChoice(result)
    setPath(result.path)
    if (result.profiles.length === 1) {
      select(folderSource(result, result.profiles[0]))
    }
  }
  return { choice, path, error, pending, edit, choose, cancelPending, api }
}

export type ImportFolder = ReturnType<typeof useBrowserImportFolder>

export function folderSource(
  folder: Choice,
  profile: BrowserImportFolderProfile
): BrowserImportSourceOption {
  return {
    key: profile.id,
    browserFamily: 'folder',
    browserLabel: folder.browserLabel,
    profileName: profile.name,
    profileDirectory: profile.id,
    directoryLabel: profile.directoryLabel,
    duplicateName: folder.profiles.some((p) => p.id !== profile.id && p.name === profile.name),
    available: {
      history: true,
      extensions: profile.format === 'chromium',
      passwords: false,
      cookies: false
    }
  }
}
