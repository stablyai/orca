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
import { useAppStore } from '@/store'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { useBotComputerLabel } from '../use-bot-host-label'

export const SLACK_APPS_URL = 'https://api.slack.com/apps'

const loadWorkspaceBrowser = () => import('@/lib/browser/workspace/workspace-browser-tab-open')

export function SlackConfigTokenBrowser({
  bot,
  onOpenRegular,
  onOpeningInOrca,
  onOpenedInOrca
}: {
  bot: BotRef
  onOpenRegular: () => void
  onOpeningInOrca: () => void
  onOpenedInOrca: (localPageId?: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const host = useBotComputerLabel(bot.hostId)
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
    onOpeningInOrca()
    const request = ++launch.current
    try {
      // A paired-only desktop may have no local project. This workspace always uses its local profile.
      const { openWorkspaceBrowserTab } = await loadWorkspaceBrowser()
      if (request !== launch.current) {
        return
      }
      const pageId = await openWorkspaceBrowserTab({
        workspaceId: FLOATING_TERMINAL_WORKTREE_ID,
        url: SLACK_APPS_URL,
        intent: { kind: 'url' }
      })
      const state = useAppStore.getState()
      if (
        request === launch.current &&
        pageId &&
        revealFloatingWorkspacePanel(state, {
          openForWindow: state.openFloatingWorkspaceForWindow
        })
      ) {
        onOpenedInOrca(pageId)
      }
    } catch (error) {
      if (request === launch.current) {
        showBrowserOpenFailure(error)
      }
    }
  }
  const openOnHost = (): void => {
    onOpeningInOrca()
    const request = ++launch.current
    openBotHostPageOrSay(bot.hostId, SLACK_APPS_URL, {
      bot,
      local: 'system',
      linkContext: {
        linkIntent: null,
        isCurrentRequest: () => request === launch.current,
        foreground: true,
        waitForInitialNavigation: true
      },
      onBrowserOpenComplete: ({ pageId }) => {
        if (request === launch.current && pageId) {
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
      select: openRegular,
      isDefault: true
    },
    {
      label: t('bots.slack.token.localOrcaBrowser', 'Orca browser on this computer'),
      description: t('bots.slack.token.localOrcaSignIn', 'Slack sign-in in Orca on this computer.'),
      Icon: Monitor,
      select: () => void openHere()
    }
  ]
  if (host) {
    choices.push({
      label: t('bots.slack.token.pairedOrcaBrowser', 'Orca browser on {{host}}', { host }),
      description: t('bots.slack.token.pairedOrcaSignIn', 'Slack sign-in in Orca for {{host}}.', {
        host
      }),
      Icon: Server,
      select: openOnHost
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
        {choices.map(({ label, description, Icon, select, isDefault }) => (
          <DropdownMenuItem key={label} onSelect={select}>
            <Icon />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <span className="block font-medium">{label}</span>
              <span className="block text-xs text-muted-foreground">{description}</span>
            </span>
            {isDefault && (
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
