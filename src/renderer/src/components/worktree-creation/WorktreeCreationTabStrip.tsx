import React from 'react'
import { AlertTriangle, GitBranch, X } from 'lucide-react'
import { CollapsedSidebarHeaderSpacer } from '@/app-shell/chrome/CollapsedSidebarHeaderSpacer'
import { useTranslate } from '@/i18n/use-translate'

/** Match real tab chrome for same-frame creation handoff; name/cancel live here, status in the body. */
export default function WorktreeCreationTabStrip({
  title,
  isError,
  reserveCollapsedSidebarHeaderSpace,
  onCancel
}: {
  title: string
  isError: boolean
  reserveCollapsedSidebarHeaderSpace: boolean
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    // data-creation-tab-strip: the app-rail shell restyles this as its pill strip on the frame (main.css).
    <div
      data-creation-tab-strip=""
      className="flex h-[36px] shrink-0 items-stretch border-b border-border bg-card"
    >
      {reserveCollapsedSidebarHeaderSpace ? (
        // Reserve the real tab strip’s measured width; no app-region, so the floating header's drag area survives.
        <CollapsedSidebarHeaderSpacer />
      ) : null}
      {/* Match the real strip’s leading gutter inside the shell card, including when the sidebar is open;
          main.css displays it there and this drag region stays off outside the shell card. */}
      <div
        aria-hidden
        data-shell-top-strip-leading-gutter=""
        className="hidden w-tab-strip-inset shrink-0 self-stretch [-webkit-app-region:drag]"
      />
      <div
        data-creation-tab=""
        className="flex h-full max-w-[240px] items-center gap-1.5 border-r border-border px-2.5 text-xs"
      >
        {isError ? (
          <AlertTriangle className="size-3.5 shrink-0 text-destructive" />
        ) : (
          // Keep the tab glyph static; the body owns the single loading spinner.
          <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="truncate font-medium text-foreground">{title}</span>
        <button
          type="button"
          title={t('auto.components.worktree.creation.WorktreeCreationPanel.532aea14ce', 'Cancel')}
          aria-label={t(
            'auto.components.worktree.creation.WorktreeCreationPanel.a3346fc6ed',
            'Cancel worktree creation'
          )}
          onClick={onCancel}
          className="flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      </div>
    </div>
  )
}
