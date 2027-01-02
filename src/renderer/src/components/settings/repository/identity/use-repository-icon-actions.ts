import { useCallback, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  isRenderableGitHubAvatarIcon,
  type RepoIcon
} from '#shared/repository/appearance/repo-icon'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  buildRepositoryGitHubAvatarUpdate,
  resolveRepositoryGitHubAvatar
} from '../../../../runtime/repository-github/repository-icon-github'
import { useTranslate } from '@/i18n/use-translate'

export type RepoAppearanceUpdate = Partial<Pick<Repo, 'repoIcon' | 'badgeColor' | 'upstream'>>

function githubAvatarHost(repoIcon: RepoIcon): string | null {
  try {
    return repoIcon.type === 'image' ? new URL(repoIcon.src).host || null : null
  } catch {
    return null
  }
}

type RepositoryIconActions = {
  loadingGitHub: boolean
  applyGitHubAvatar: () => Promise<void>
  setIcon: (repoIcon: RepoIcon | null) => void
  resetToDefault: () => void
}

export function useRepositoryIconActions(
  repo: Repo,
  updateRepo: (repoId: string, updates: RepoAppearanceUpdate) => unknown
): RepositoryIconActions {
  const t = useTranslate()
  const [loadingGitHub, setLoadingGitHub] = useState(false)
  const mountedRef = useMountedRef()
  const queuedIconRef = useRef<{ repoId: string; icon: RepoIcon | null } | null>(null)
  const writeRepo = (repoId: string, updates: RepoAppearanceUpdate): void => {
    const result = updateRepo(repoId, updates)
    if (!('repoIcon' in updates)) {
      return
    }
    const write = { repoId, icon: updates.repoIcon ?? null }
    queuedIconRef.current = write
    const clear = (): void => {
      if (queuedIconRef.current === write) {
        queuedIconRef.current = null
      }
    }
    void Promise.resolve(result).then(clear, clear)
  }
  // Resolve avatars/upstream on the selected repo owner, independent of focused host.
  const selectedHost = parseExecutionHostId(getRepoExecutionHostId(repo))
  const ownerEnvironmentId = selectedHost?.kind === 'runtime' ? selectedHost.environmentId : null
  const runtimeTarget = useMemo(
    () => runtimeTargetForOwnerEnvironment(ownerEnvironmentId),
    [ownerEnvironmentId]
  )

  const resolveGitHubAvatar = useCallback(
    (options?: { forceLive?: boolean }) =>
      resolveRepositoryGitHubAvatar(runtimeTarget, repo, options),
    [runtimeTarget, repo]
  )

  const applyGitHubAvatar = async (): Promise<void> => {
    setLoadingGitHub(true)
    // Why: settle into a value instead of try/finally, which the React Compiler can't lower.
    const resolution = await resolveGitHubAvatar({ forceLive: true }).catch(() => null)
    if (!mountedRef.current) {
      return
    }
    setLoadingGitHub(false)
    if (!resolution) {
      toast.error(
        t(
          'auto.components.settings.RepositoryIconPicker.d71df44587',
          'Failed to resolve the GitHub repo.'
        )
      )
      return
    }
    if (!resolution.repoIcon) {
      toast.error(
        t(
          'auto.components.settings.RepositoryIconPicker.f79972271a',
          'No GitHub remote found for this repo.'
        )
      )
      return
    }
    if (!isRenderableGitHubAvatarIcon(resolution.repoIcon)) {
      const updates = buildRepositoryGitHubAvatarUpdate(repo, {
        repoIcon: null,
        upstream: resolution.upstream
      })
      if (updates) {
        writeRepo(repo.id, updates)
      }
      toast.error(
        t('auto.components.TaskPage.745ae567d4', '"{{value0}}" is not available for {{value1}}', {
          value0: t('auto.components.settings.RepositoryIconPicker.githubAvatar', 'GitHub avatar'),
          value1: githubAvatarHost(resolution.repoIcon) ?? 'GitHub Enterprise'
        })
      )
      return
    }
    const updates = buildRepositoryGitHubAvatarUpdate(repo, resolution)
    if (updates) {
      writeRepo(repo.id, updates)
    }
  }

  const setIcon = (repoIcon: RepoIcon | null): void => {
    writeRepo(repo.id, { repoIcon })
  }

  // The default mark is the project's letters; leave a non-renderable GHES carrier untouched.
  const resetToDefault = (): void => {
    const pending = queuedIconRef.current?.repoId === repo.id ? queuedIconRef.current : null
    const hasEffectiveIcon = pending
      ? pending.icon !== null
      : Boolean(repo.repoIcon && isRenderableGitHubAvatarIcon(repo.repoIcon))
    if (hasEffectiveIcon) {
      writeRepo(repo.id, { repoIcon: null })
    }
  }

  return { loadingGitHub, applyGitHubAvatar, setIcon, resetToDefault }
}
