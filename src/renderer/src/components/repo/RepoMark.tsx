import React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  repoMarkKey,
  resolveRepoMarkAppearances,
  type RepoMarkAppearance
} from '../../../../shared/repository/appearance/repo-mark-appearance'
import {
  DEFAULT_REPO_BADGE_COLOR,
  resolveRepoBadgeColor
} from '../../../../shared/repository/appearance/repo-badge-color'
import type { DefaultProjectIcon } from '#shared/repository/appearance/repo-icon'
import { RepoIconGlyph } from './repo-icon'

export type RepoMarkRepo = Pick<
  Repo,
  'id' | 'badgeColor' | 'repoIcon' | 'addedAt' | 'executionHostId' | 'connectionId' | 'displayName'
>

type ResolvedAppearances = {
  defaultIcon: DefaultProjectIcon | undefined
  appearances: Map<string, RepoMarkAppearance>
}

// Every card asks for its mark; resolve the whole catalog once per repos snapshot.
const appearancesByRepos = new WeakMap<readonly Repo[], ResolvedAppearances>()

function appearancesFor(
  repos: readonly Repo[],
  defaultIcon: DefaultProjectIcon | undefined
): Map<string, RepoMarkAppearance> {
  const resolved = appearancesByRepos.get(repos)
  if (resolved && resolved.defaultIcon === defaultIcon) {
    return resolved.appearances
  }
  const appearances = resolveRepoMarkAppearances(repos, defaultIcon)
  appearancesByRepos.set(repos, { defaultIcon, appearances })
  return appearances
}

export function useDefaultProjectIcon(): DefaultProjectIcon | undefined {
  return useAppStoreKey('settings', (settings) => settings?.defaultProjectIcon)
}

export function useRepoMarkAppearances(): ReadonlyMap<string, RepoMarkAppearance> {
  return appearancesFor(useAppStoreKey('repos'), useDefaultProjectIcon())
}

export function useRepoMarkAppearance(repo: RepoMarkRepo): RepoMarkAppearance {
  const repos = useAppStoreKey('repos')
  const defaultIcon = useDefaultProjectIcon()
  return (
    appearancesFor(repos, defaultIcon).get(repoMarkKey(repo)) ??
    // A repo not in the catalog yet (e.g. mid-add) resolves on its own.
    resolveRepoMarkAppearances([repo], defaultIcon).get(repoMarkKey(repo)) ?? {
      icon: repo.repoIcon ?? { type: 'letters', text: '?' },
      color: resolveRepoBadgeColor(repo.badgeColor)
    }
  )
}

/** What Auto would pick for this project right now, so the Auto swatch can preview it. */
export function useRepoAutoMarkColor(repo: RepoMarkRepo): string {
  const repos = useAppStoreKey('repos')
  const defaultIcon = useDefaultProjectIcon()
  const key = repoMarkKey(repo)
  return React.useMemo(() => {
    const asAuto = repos.map((candidate) =>
      repoMarkKey(candidate) === key
        ? { ...candidate, badgeColor: DEFAULT_REPO_BADGE_COLOR }
        : candidate
    )
    return (
      resolveRepoMarkAppearances(asAuto, defaultIcon).get(key)?.color ?? DEFAULT_REPO_BADGE_COLOR
    )
  }, [repos, defaultIcon, key])
}

// Why: icons and emoji sit on a faint fill with a hairline edge so they read as a mark like letters do.
const GLYPH_FILL_PERCENT = 16
const GLYPH_BORDER_PERCENT = 25

function glyphTileStyle(color: string): React.CSSProperties {
  // Neutral has no hue to tint with, so it borrows the foreground at half strength.
  const base = color === DEFAULT_REPO_BADGE_COLOR ? 'var(--foreground)' : color
  const fill = color === DEFAULT_REPO_BADGE_COLOR ? GLYPH_FILL_PERCENT / 2 : GLYPH_FILL_PERCENT
  return {
    backgroundColor: `color-mix(in srgb, ${base} ${fill}%, transparent)`,
    boxShadow: `inset 0 0 0 0.5px color-mix(in srgb, ${base} ${GLYPH_BORDER_PERCENT}%, transparent)`
  }
}

// Why: a hueless tile reads as a muddy box behind an icon or emoji, so draw the glyph bare.
export function isBareRepoMark({ icon, color }: RepoMarkAppearance): boolean {
  return (icon.type === 'lucide' || icon.type === 'emoji') && color === DEFAULT_REPO_BADGE_COLOR
}

const MARK_SIZES = {
  // Why: emoji glyphs scale with font size (0.9em), so the text size pins them to the icon box.
  sm: { box: 'size-4 rounded-[4px] text-xs', icon: 'size-3.5' },
  md: { box: 'size-4 rounded-[4px] text-xs', icon: 'size-3.5' }
} as const

export function RepoMarkView({
  appearance,
  size = 'sm',
  className
}: {
  appearance: RepoMarkAppearance
  size?: keyof typeof MARK_SIZES
  className?: string
}): React.JSX.Element {
  const sizes = MARK_SIZES[size]
  const repoIcon = appearance.icon
  // Letters and pictures fill the mark; icons and emoji sit inset on a tile.
  const fills = repoIcon.type === 'letters' || repoIcon.type === 'image'
  const bare = isBareRepoMark(appearance)
  const glyphSize = fills ? 'size-full' : sizes.icon
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 items-center justify-center overflow-hidden',
        sizes.box,
        className
      )}
      style={fills || bare ? undefined : glyphTileStyle(appearance.color)}
    >
      <RepoIconGlyph
        repoIcon={repoIcon}
        color={bare ? undefined : appearance.color}
        className={glyphSize}
        iconClassName={glyphSize}
      />
    </span>
  )
}

/** The card-header mark: one tile shape for lucide, emoji and avatar icons alike. */
export function RepoMarkTile({
  appearance,
  className
}: {
  appearance: RepoMarkAppearance
  className?: string
}): React.JSX.Element {
  const repoIcon = appearance.icon
  const neutral = appearance.color === DEFAULT_REPO_BADGE_COLOR
  const image = repoIcon.type === 'image'
  const letters = repoIcon.type === 'letters'
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-[10px] text-[22px]',
        // Images fill the tile edge to edge; a hairline keeps dark avatars off the dark card.
        image && 'ring-1 ring-border ring-inset',
        className
      )}
      // Letters and pictures carry their own colors; icons and emoji sit on a faint tile.
      style={letters || image ? undefined : glyphTileStyle(appearance.color)}
    >
      <RepoIconGlyph
        repoIcon={repoIcon}
        // Letters and images fill the tile edge to edge; glyphs sit centered in the tint.
        color={letters ? appearance.color : neutral ? undefined : appearance.color}
        className={image || letters ? 'size-full rounded-none' : 'size-[22px]'}
        iconClassName={
          image
            ? 'size-full rounded-none object-cover'
            : letters
              ? 'size-full rounded-none'
              : 'size-[22px]'
        }
      />
    </span>
  )
}

export function RepoMark({
  repo,
  size,
  className
}: {
  repo: RepoMarkRepo
  size?: keyof typeof MARK_SIZES
  className?: string
}): React.JSX.Element {
  const appearance = useRepoMarkAppearance(repo)
  return <RepoMarkView appearance={appearance} size={size} className={className} />
}
