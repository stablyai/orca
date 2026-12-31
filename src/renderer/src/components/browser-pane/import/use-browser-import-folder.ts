import { useEffect, useRef, useState } from 'react'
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
  profileId: string
) {
  const mounted = useMountedRef()
  const [choice, setChoice] = useState<Choice | null>(null)
  const [path, setPath] = useState('')
  const [error, setError] = useState<FolderError | null>(null)
  const [pending, setPending] = useState<'browse' | 'path' | null>(null)
  const generation = useRef(0)
  const grant = useRef<string | null>(null)

  useEffect(
    () => () => {
      generation.current++
      if (grant.current) {
        void api?.release(grant.current).catch(() => {})
      }
      grant.current = null
    },
    [api]
  )

  function edit(value: string) {
    generation.current++
    if (grant.current) {
      void api?.release(grant.current).catch(() => {})
    }
    grant.current = null
    setChoice(null)
    setError(null)
    setPath(value)
    setPending(null)
  }

  async function choose(
    value: string | undefined,
    select: (option: BrowserImportSourceOption) => void
  ) {
    if (!api) {
      return
    }
    const request = ++generation.current
    setPending(value === undefined ? 'browse' : 'path')
    setError(null)
    const result = await api
      .chooseFolder(profileId, value)
      .catch(() => ({ status: 'unreadable' as const }))
    if (!mounted.current || generation.current !== request) {
      if (result.status === 'selected') {
        void api.release(result.profiles[0].id).catch(() => {})
      }
      return
    }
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
  return { choice, path, error, pending, edit, choose, api }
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
