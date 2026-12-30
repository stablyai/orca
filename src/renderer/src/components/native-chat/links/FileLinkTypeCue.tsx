import type { ReactNode } from 'react'
import { FileText, Globe } from 'lucide-react'
import { cn } from '@/lib/class-names'
import {
  nativeChatFileLinkBadge,
  nativeChatFileLinkKind,
  type NativeChatFileLinkKind
} from '#shared/native-chat/file-access/file-link-kind'
import { routeNativeChatHref } from '#shared/native-chat/file-access/native-chat-href-routing'

/** Monochrome stroke icon matching a file link's type (HTML page, PDF, or generic file). */
export function FileLinkTypeIcon({
  kind,
  className
}: {
  kind: NativeChatFileLinkKind
  className?: string
}): React.JSX.Element {
  const Icon = kind === 'html' ? Globe : FileText
  return <Icon aria-hidden="true" className={cn('size-3 shrink-0', className)} />
}

/** Compact monochrome HTML/PDF badge; returns null for generic files. */
export function FileLinkTypeBadge({
  kind,
  className
}: {
  kind: NativeChatFileLinkKind
  className?: string
}): React.JSX.Element | null {
  const badge = nativeChatFileLinkBadge(kind)
  if (!badge) {
    return null
  }
  return (
    <span
      aria-hidden="true"
      data-file-link-badge={kind}
      className={cn(
        'inline-flex shrink-0 items-center rounded border border-border bg-muted px-1 py-0 font-mono text-3xs font-medium leading-4 tracking-wide text-muted-foreground no-underline',
        className
      )}
    >
      {badge}
    </span>
  )
}

/** Wraps explicit chat file-link text with its monochrome file-type icon and optional HTML/PDF badge. */
export function withExplicitFileLinkCue(
  href: string | undefined,
  explicit: boolean,
  children: ReactNode
): ReactNode {
  if (!explicit) {
    return children
  }
  const route = routeNativeChatHref(href)
  if (route.kind !== 'file') {
    return children
  }
  const kind = nativeChatFileLinkKind(route.pathText, {
    pathKind: route.pathKind === 'literal' ? 'literal' : 'resolved'
  })
  return (
    <>
      <FileLinkTypeIcon kind={kind} className="mr-1 inline-block align-[-0.125em]" />
      {children}
      <FileLinkTypeBadge kind={kind} className="ml-1 align-[0.05em]" />
    </>
  )
}
