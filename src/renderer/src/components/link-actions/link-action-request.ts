import type { HttpLinkAction } from '@/lib/browser/navigation/http-link-destinations'

export type LinkActionKind = 'url' | 'file' | 'workspace' | 'terminal' | 'task'

export type LinkAction = HttpLinkAction

/** A pending destination choice for one clicked link, anchored at the pointer. */
export type LinkActionRequest = {
  anchorX: number
  anchorY: number
  destination: string
  /** Copied instead of destination when the shown target differs from the resolved path. */
  copyValue?: string
  /** The file's host is still naming the path to copy; settles to copyValue when it can't, never rejects. */
  pendingCopyValue?: Promise<string>
  kind: LinkActionKind
  primary: LinkAction
  alternate?: LinkAction
  /** Rows after primary/alternate that have no click shortcut. */
  secondaryActions?: readonly LinkAction[]
  /** Other forms of a file's path to copy; kept apart from the rows that open it. */
  copyActions?: readonly LinkAction[]
  /** Hands focus back to the surface that owned the click (terminal, chat transcript). */
  restoreFocus: () => void
}

export function closeLinkActionRequest<T extends LinkActionRequest>(
  current: T | null,
  dismissed?: T
): T | null {
  return dismissed && current !== dismissed ? current : null
}
