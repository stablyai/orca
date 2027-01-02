import { useState } from 'react'
import { DEFAULT_REPO_BADGE_COLOR } from '#shared/repository/appearance/repo-badge-color'
import { isRenderableGitHubAvatarIcon } from '#shared/repository/appearance/repo-icon'
import {
  repoMarkKey,
  resolveRepoMarkAppearances
} from '#shared/repository/appearance/repo-mark-appearance'
import type { SectionRepo } from '../../worktree/workspace-list/workspace-list-types'
import { sectionRepoColor } from '../../worktree/repositories/workspace-filter-repos'
import { readMobileRepoIcon, type MobileRenderableRepoIcon } from '../host-screen-reply-schema'

type RepoLook = { color: string; icon: MobileRenderableRepoIcon | null }

function buildRepoLookById(
  repoById: ReadonlyMap<string, SectionRepo>
): ReadonlyMap<string, RepoLook> {
  const entries = [...repoById].map(([id, repo]) => ({
    id,
    repo,
    icon: readMobileRepoIcon(repo.repoIcon)
  }))
  const marks = entries.some(({ icon }) => !isRenderableGitHubAvatarIcon(icon))
    ? resolveRepoMarkAppearances(
        entries.map(({ id, repo, icon }) => ({
          id,
          displayName: repo.displayName,
          badgeColor: repo.badgeColor ?? DEFAULT_REPO_BADGE_COLOR,
          addedAt: typeof repo.addedAt === 'number' ? repo.addedAt : 0,
          connectionId: repo.connectionId,
          executionHostId: repo.executionHostId,
          repoIcon:
            icon?.type === 'image'
              ? isRenderableGitHubAvatarIcon(icon)
                ? { type: 'image', src: icon.src, source: 'upload', label: icon.label }
                : undefined
              : (icon ?? undefined)
        }))
      )
    : null
  return new Map(
    entries.map(({ id, repo, icon }) => {
      if (!marks || isRenderableGitHubAvatarIcon(icon)) {
        return [id, { color: sectionRepoColor(repo), icon }]
      }
      const mark = marks.get(
        repoMarkKey({ id, executionHostId: repo.executionHostId, connectionId: repo.connectionId })
      )
      return [
        id,
        mark
          ? { color: mark.color, icon: mark.icon }
          : { color: sectionRepoColor(repo), icon: null }
      ]
    })
  )
}

// The fields the icon renders from; an unchanged data URL is the same string instance, so this stays cheap.
function sameIcon(a: MobileRenderableRepoIcon | null, b: MobileRenderableRepoIcon | null): boolean {
  if (a === null || b === null) {
    return a === b
  }
  if (a.type === 'lucide') {
    return b.type === 'lucide' && a.name === b.name
  }
  if (a.type === 'emoji') {
    return b.type === 'emoji' && a.emoji === b.emoji
  }
  if (a.type === 'letters') {
    return b.type === 'letters' && a.text === b.text
  }
  return b.type === 'image' && a.src === b.src && a.label === b.label
}

function sameLooks(a: ReadonlyMap<string, RepoLook>, b: ReadonlyMap<string, RepoLook>): boolean {
  if (a.size !== b.size) {
    return false
  }
  for (const [id, look] of b) {
    const held = a.get(id)
    if (!held || held.color !== look.color || !sameIcon(held.icon, look.icon)) {
      return false
    }
  }
  return true
}

/**
 * Each repo's colour and icon, keeping the same map until one of them changes. The repo map is rebuilt on
 * every row poll (it adds stand-ins for rows' unknown repos), and a new look map would redraw every row and header.
 */
export function useRepoLookById(
  repoById: ReadonlyMap<string, SectionRepo>
): ReadonlyMap<string, RepoLook> {
  const [looks, setLooks] = useState(() => buildRepoLookById(repoById))
  const [lookedAt, setLookedAt] = useState(repoById)
  if (lookedAt !== repoById) {
    setLookedAt(repoById)
    const next = buildRepoLookById(repoById)
    if (!sameLooks(looks, next)) {
      setLooks(next)
    }
  }
  return looks
}
