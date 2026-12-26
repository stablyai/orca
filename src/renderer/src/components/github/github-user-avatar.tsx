import { useState } from 'react'
import { cn } from '@/lib/class-names'

const GITHUB_AVATAR_SIZE = 96

function githubAvatarUrl(login: string): string {
  return `https://github.com/${encodeURIComponent(login)}.png?size=64`
}

// Clamp github.com CDN avatars to 96px (3x crisp at 24-32px) without altering GHES URLs.
function clampGitHubAvatarUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    if (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      parsed.hostname.toLowerCase() === 'avatars.githubusercontent.com'
    ) {
      const current = Number(parsed.searchParams.get('s') ?? parsed.searchParams.get('size'))
      if (!Number.isFinite(current) || current <= 0 || current > GITHUB_AVATAR_SIZE) {
        parsed.searchParams.delete('size')
        parsed.searchParams.set('s', String(GITHUB_AVATAR_SIZE))
        return parsed.toString()
      }
    }
  } catch {
    // Keep non-URL strings untouched so img onError handles fallback cleanly.
  }
  return rawUrl
}

function initialsFor(login: string, name?: string | null): string {
  const source = (name?.trim() || login).trim()
  if (!source) {
    return '?'
  }
  // Iterate Unicode code points and skip symbols so emoji cannot produce broken surrogate initials.
  const alnum = (word: string): string[] => [...word].filter((ch) => /[\p{L}\p{N}]/u.test(ch))
  const parts = source.split(/\s+/).filter(Boolean)
  const letters =
    parts.length >= 2
      ? parts
          .map((word) => alnum(word)[0])
          .filter(Boolean)
          .slice(0, 2)
          .join('')
      : alnum(source).slice(0, 2).join('')
  return letters.toUpperCase() || '?'
}

/** Prefer API avatar URLs for GHES; blank API values/logins must not create bogus requests. */
export function resolveGitHubUserAvatarSrc(
  login: string,
  avatarUrl?: string | null
): string | null {
  const fromApi = avatarUrl?.trim()
  if (fromApi) {
    return clampGitHubAvatarUrl(fromApi)
  }
  const trimmedLogin = login.trim()
  if (!trimmedLogin) {
    return null
  }
  return githubAvatarUrl(trimmedLogin)
}

export function GitHubUserAvatar({
  login,
  name,
  avatarUrl,
  title,
  className
}: {
  login: string
  name?: string | null
  avatarUrl?: string | null
  title?: string
  className?: string
}): React.JSX.Element {
  // Track the failed URL so late detail enrichment can retry a GHES avatar after the public-login fallback fails.
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const src = resolveGitHubUserAvatarSrc(login, avatarUrl)
  if (src && failedSrc !== src) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        title={title}
        onError={() => setFailedSrc(src)}
        className={cn(
          'shrink-0 rounded-full border border-border/50 bg-muted object-cover',
          className
        )}
      />
    )
  }
  return (
    <span
      title={title}
      aria-hidden
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full border border-border/50 bg-muted text-[10px] font-semibold text-muted-foreground',
        className
      )}
    >
      {initialsFor(login, name)}
    </span>
  )
}
