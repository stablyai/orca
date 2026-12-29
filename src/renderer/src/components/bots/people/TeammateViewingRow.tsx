// Whose workspace the main area shows while it is a teammate's, and the way back. One row across
// the whole area above every tab strip, at the strip row's height; it is the window's drag region.
import { useEffect } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { CollapsedSidebarHeaderSpacer } from '@/app-shell/chrome/CollapsedSidebarHeaderSpacer'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ConnectorAvatar } from '@/components/ConnectorAvatar'
import {
  homeOfPersonWorkspace,
  type PersonWorkspaceKey
} from '../../../../../shared/workspace/identity/person-workspace-key'
import { useViewedTeammateName } from './use-viewed-teammate-name'
import { endTeammateView } from '@/runtime/teammate-view/teammate-view-owner'

/** Esc is the way back only where it types nothing: a terminal, editor or field keeps its own. */
function typesEscape(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest('input, textarea, select, .xterm, .monaco-editor') !== null)
  )
}

export function TeammateViewingRow({
  view
}: {
  view: PersonWorkspaceKey
}): React.JSX.Element | null {
  const t = useTranslate()
  const home = homeOfPersonWorkspace(view)
  const name = useViewedTeammateName(view)
  const sidebarOpen = useAppStoreKey('sidebarOpen')
  const rightSidebarOpen = useAppStoreKey('rightSidebarOpen')
  useEffect(() => {
    if (!home) {
      return undefined
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented && !typesEscape(event.target)) {
        endTeammateView(home, 'escape')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [home])
  if (!home || name === null) {
    return null
  }
  return (
    <div
      data-teammate-viewing-row=""
      className="flex h-(--app-header-height) shrink-0 items-center gap-2.5 bg-app-canvas pr-1.5 pl-3 text-xs [-webkit-app-region:drag]"
    >
      {/* Same spacers the top strip keeps: the floating sidebar toggles stay clickable. */}
      {sidebarOpen ? null : (
        <CollapsedSidebarHeaderSpacer className="-ml-3 [-webkit-app-region:no-drag]" />
      )}
      <ConnectorAvatar avatarUrl={null} name={name} className="size-4" />
      <p className="m-0 min-w-0 flex-1 truncate font-medium text-foreground">
        {t('bots.people.viewing', 'Viewing {{name}}’s workspace', { name })}
      </p>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost-muted"
            size="xs"
            className="[-webkit-app-region:no-drag]"
            onClick={() => endTeammateView(home, 'back')}
          >
            {t('bots.people.back', 'Back')}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t('bots.people.backTip', 'Back (Esc)')}</TooltipContent>
      </Tooltip>
      {rightSidebarOpen ? null : (
        <div
          data-window-controls-inset=""
          className="w-[calc(40px+var(--window-controls-width,0px))] shrink-0 [-webkit-app-region:no-drag]"
        />
      )}
    </div>
  )
}
