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
import { revealFloatingWorkspacePanel } from '@/components/floating-terminal/workspace/floating-workspace-panel-reveal'
import { useTranslate } from '@/i18n/use-translate'
import { openBotHostPageOrSay } from '@/lib/bot-host-page'
import type { BotRef } from '@/lib/bot-hosts'
import { showBrowserOpenFailure } from '@/lib/browser/workspace/workspace-browser-open-failure-toast'
import { activateBrowserWorkspaceTab } from '@/lib/browser/workspace/browser-workspace-tab-activation'
import type { BrowserOpenResult } from '@/lib/browser/navigation/browser-link-destination'
import { useAppStore } from '@/store'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { useBotComputerLabel } from '../use-bot-host-label'

export const SLACK_APPS_URL = 'https://api.slack.com/apps'

const loadWorkspaceBrowser = () =>
  import('@/lib/browser/workspace/workspace-browser-tab-open-for-link')

export function SlackConfigTokenBrowser({
  bot,
  onOpenRegular,
  onOpeningInOrca,
  onOpenedInOrca
}: {
  bot: BotRef
  onOpenRegular: () => void
  onOpeningInOrca: () => void
  onOpenedInOrca: (localPage?: BrowserOpenResult) => void
}): React.JSX.Element {
  const t = useTranslate()
  const host = useBotComputerLabel(bot.hostId)
  const launch = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      launch.current?.abort()
    },
    []
  )

  const openRegular = (): void => {
    launch.current?.abort()
    onOpenRegular()
  }
  const beginOrcaLaunch = (): AbortSignal => {
    onOpeningInOrca()
    launch.current?.abort()
    const request = new AbortController()
    launch.current = request
    return request.signal
  }
  const openHere = async (): Promise<void> => {
    const request = beginOrcaLaunch()
    try {
      // A paired-only desktop may have no local project. This workspace always uses its local profile.
      const { openWorkspaceBrowserTabForLink } = await loadWorkspaceBrowser()
      if (request.aborted) {
        return
      }
      const opened = await openWorkspaceBrowserTabForLink({
        workspaceId: FLOATING_TERMINAL_WORKTREE_ID,
        url: SLACK_APPS_URL,
        intent: { kind: 'url' },
        // The setup owns revealing the local panel without enabling it in Settings.
        focusOnCreate: false,
        linkContext: {
          linkIntent: null,
          isCurrentRequest: () => !request.aborted,
          reuseWebsite: true
        }
      })
      if (request.aborted) {
        return
      }
      if (opened.status !== 'opened') {
        showBrowserOpenFailure(null)
        return
      }
      const { worktreeId, browserWorkspaceId, browserPageId, executionHostId } = opened.result
      const state = useAppStore.getState()
      if (
        !revealFloatingWorkspacePanel(state, {
          openForWindow: state.openFloatingWorkspaceForWindow
        })
      ) {
        return
      }
      if (
        !activateBrowserWorkspaceTab({
          worktreeId,
          workspaceId: browserWorkspaceId,
          pageId: browserPageId,
          executionHostId
        })
      ) {
        showBrowserOpenFailure(null)
        return
      }
      onOpenedInOrca(opened.result)
    } catch (error) {
      if (!request.aborted) {
        showBrowserOpenFailure(error)
      }
    }
  }
  const openOnHost = (): void => {
    const request = beginOrcaLaunch()
    openBotHostPageOrSay(bot.hostId, SLACK_APPS_URL, {
      bot,
      local: 'system',
      linkContext: {
        linkIntent: null,
        isCurrentRequest: () => !request.aborted,
        foreground: true,
        reuseWebsite: true,
        initialNavigationSignal: request
      },
      onBrowserOpenComplete: ({ pageId }) => {
        if (!request.aborted && pageId) {
          onOpenedInOrca()
        }
      }
    })
  }
  const openIn = t('bots.slack.token.openIn', 'Open in…')
  const regular = t('bots.slack.token.regularBrowser', 'Regular browser on this computer')
  const choices = [
    {
      label: regular,
      description: t('bots.slack.token.regularSignIn', 'Slack sign-in in your regular browser.'),
      Icon: Globe,
      destination: 'regular'
    },
    {
      label: t('bots.slack.token.localOrcaBrowser', 'Orca browser on this computer'),
      description: t('bots.slack.token.localOrcaSignIn', 'Slack sign-in in Orca on this computer.'),
      Icon: Monitor,
      destination: 'local'
    }
  ]
  if (host) {
    choices.push({
      label: t('bots.slack.token.pairedOrcaBrowser', 'Orca browser on {{host}}', { host }),
      description: t('bots.slack.token.pairedOrcaSignIn', 'Slack sign-in in Orca for {{host}}.', {
        host
      }),
      Icon: Server,
      destination: 'paired'
    })
  }
  return (
    <DropdownMenu modal={false}>
      <div className="flex w-full items-stretch rounded-md border border-border bg-background shadow-xs dark:border-input dark:bg-input/30">
        <Button
          type="button"
          variant="menu-launch"
          className="justify-center whitespace-normal focus-visible:z-10"
          title={regular}
          onClick={openRegular}
        >
          {t('bots.slack.token.open', 'Get config token')}
          <ExternalLink />
        </Button>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="menu-segment"
            size="icon"
            className="w-10 focus-visible:z-10"
            aria-label={openIn}
            title={openIn}
          >
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
      </div>
      <DropdownMenuContent
        align="end"
        surface="security"
        className="w-[min(28.875rem,calc(100vw-5.125rem))]"
      >
        {choices.map(({ label, description, Icon, destination }) => (
          <DropdownMenuItem
            key={destination}
            onSelect={() => {
              if (destination === 'regular') {
                openRegular()
              } else if (destination === 'local') {
                void openHere()
              } else {
                openOnHost()
              }
            }}
          >
            <Icon />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <span className="block font-medium">{label}</span>
              <span className="block text-xs text-muted-foreground">{description}</span>
            </span>
            {destination === 'regular' && (
              <span className="text-2xs text-muted-foreground">
                {t('bots.slack.token.defaultBrowser', 'Default')}
              </span>
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
