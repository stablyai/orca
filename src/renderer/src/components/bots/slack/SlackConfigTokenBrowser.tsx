// @protected-copy: drawn inside the security-surface setup dialog
import { useEffect, useRef } from 'react'
import { ChevronDown, ExternalLink, Globe, Monitor, Server } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { SECURITY_SURFACE_CLASS } from '@/components/ui/security-surface'
import { revealFloatingWorkspacePanel } from '@/components/floating-terminal/workspace/floating-workspace-panel-reveal'
import { useTranslate } from '@/i18n/use-translate'
import { openBotHostPageOrSay } from '@/lib/bot-host-page'
import { showBrowserOpenFailure } from '@/lib/browser/workspace/workspace-browser-open-failure-toast'
import { useAppStore } from '@/store'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useBotComputerLabel } from '../use-bot-host-label'

export const SLACK_APPS_URL = 'https://api.slack.com/apps'

export function SlackConfigTokenBrowser({
  hostId,
  onOpenRegular,
  onOpenedInOrca
}: {
  hostId: ExecutionHostId
  onOpenRegular: () => void
  onOpenedInOrca: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const host = useBotComputerLabel(hostId)
  const launch = useRef(0)
  useEffect(
    () => () => {
      launch.current++
    },
    []
  )

  const openRegular = (): void => {
    launch.current++
    onOpenRegular()
  }
  const openHere = async (): Promise<void> => {
    const request = ++launch.current
    try {
      // A paired-only desktop may have no local project. This workspace always uses its local profile.
      const { openWorkspaceBrowserTab } =
        await import('@/lib/browser/workspace/workspace-browser-tab-open')
      if (request !== launch.current) {
        return
      }
      const pageId = await openWorkspaceBrowserTab({
        workspaceId: FLOATING_TERMINAL_WORKTREE_ID,
        url: SLACK_APPS_URL,
        intent: { kind: 'url' }
      })
      if (
        request === launch.current &&
        pageId &&
        revealFloatingWorkspacePanel(useAppStore.getState())
      ) {
        onOpenedInOrca()
      }
    } catch (error) {
      if (request === launch.current) {
        showBrowserOpenFailure(error)
      }
    }
  }
  const openOnHost = (): void => {
    const request = ++launch.current
    openBotHostPageOrSay(hostId, SLACK_APPS_URL, {
      local: 'system',
      onBrowserOpenComplete: ({ pageId }) => {
        if (request === launch.current && pageId) {
          onOpenedInOrca()
        }
      }
    })
  }
  const openIn = t('bots.slack.token.openIn', 'Open in…')
  const regular = t('bots.slack.token.regularBrowser', 'Regular browser on this computer')
  return (
    <DropdownMenu modal={false}>
      <div className="flex w-full">
        <Button
          type="button"
          variant="outline"
          className="min-w-0 flex-1 rounded-r-none whitespace-normal focus-visible:z-10"
          title={regular}
          onClick={openRegular}
        >
          {t('bots.slack.token.open', 'Get config token')}
          <ExternalLink />
        </Button>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="-ml-px w-10 rounded-l-none aria-expanded:bg-accent focus-visible:z-10"
            aria-label={openIn}
            title={openIn}
          >
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
      </div>
      <DropdownMenuContent
        align="end"
        className={`${SECURITY_SURFACE_CLASS} w-[min(28.875rem,calc(100vw-5.125rem))]`}
      >
        <DropdownMenuItem onSelect={openRegular}>
          <Globe />
          <span className="min-w-0 flex-1">
            <span className="block font-medium">{regular}</span>
            <span className="block text-xs text-muted-foreground">
              {t('bots.slack.token.regularSignIn', 'Slack sign-in in your regular browser.')}
            </span>
          </span>
          <span className="text-2xs text-muted-foreground">
            {t('bots.slack.token.defaultBrowser', 'Default')}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void openHere()}>
          <Monitor />
          <span className="min-w-0">
            <span className="block font-medium">
              {t('bots.slack.token.localOrcaBrowser', 'Orca browser on this computer')}
            </span>
            <span className="block text-xs text-muted-foreground">
              {t('bots.slack.token.localOrcaSignIn', 'Slack sign-in in Orca on this computer.')}
            </span>
          </span>
        </DropdownMenuItem>
        {host && (
          <DropdownMenuItem onSelect={openOnHost}>
            <Server />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className="block font-medium">
                {t('bots.slack.token.pairedOrcaBrowser', 'Orca browser on {{host}}', { host })}
              </span>
              <span className="block text-xs text-muted-foreground">
                {t('bots.slack.token.pairedOrcaSignIn', 'Slack sign-in in Orca for {{host}}.', {
                  host
                })}
              </span>
            </span>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
