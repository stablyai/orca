import React, { useId, useRef } from 'react'
import { BookMarked, Check, Loader2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { awaitGitHubChange, useGitHubAwait } from '@/lib/bots/connectors/bot-github-state'
import type { BotRef } from '@/lib/bot-hosts'
import { focusOpenedBrowserLink } from '@/lib/browser/navigation/browser-link-focus'
import {
  connectorBrowserChoices,
  type ConnectorBrowser
} from '@/lib/bots/connectors/connector-page-browser-policy'
import {
  closeGitHubInstall,
  GITHUB_INSTALL_FOLLOW,
  type GitHubInstallRecord,
  minimizeGitHubInstall,
  tripToGitHubInstall
} from '@/lib/bots/connectors/bot-github-install-record'
import { useConnectorConnect } from '@/lib/bots/connectors/connector-connect-state'
import type { ConnectorGitHubInstallation } from '#shared/connector-bot-github-contract'
import { ConnectWaiting } from '../connectors/connector-connect-parts'
import { ConnectorPageBrowserPicker } from '../connectors/ConnectorPageBrowserPicker'
import { gitHubInstallationLabel, gitHubInstallationsSummary } from './bot-github-copy'
import { GitHubRepositoryGroups } from './github-repository-groups'

/** What a trip to GitHub added to installs the owner already had: new installs, and repositories. */
function addedFromGitHub(
  before: readonly ConnectorGitHubInstallation[],
  after: readonly ConnectorGitHubInstallation[]
): { newInstalls: Set<string>; names: string[] } {
  const newInstalls = new Set<string>()
  const names: string[] = []
  // A first install is the whole list, nothing to point out.
  if (before.length === 0) {
    return { newInstalls, names }
  }
  for (const installation of after) {
    const was = before.find((old) => old.installationId === installation.installationId)
    if (!was) {
      newInstalls.add(installation.installationId)
      names.push(installation.accountLogin)
    } else if (was.repositories && installation.repositories) {
      const had = new Set(was.repositories.map((repository) => repository.fullName))
      for (const repository of installation.repositories) {
        if (!had.has(repository.fullName)) {
          names.push(repository.fullName)
        }
      }
    }
  }
  return { newInstalls, names }
}

/** What the pill reports once GitHub saved: each repository added, or an organization added whole. */
export function addedOnGitHub(
  before: readonly ConnectorGitHubInstallation[],
  after: readonly ConnectorGitHubInstallation[]
): string[] {
  return after.flatMap((installation) => {
    const was = before.find((old) => old.installationId === installation.installationId)
    if (!installation.repositories || was?.repositories === null) {
      return was ? [] : [installation.accountLogin]
    }
    const had = new Set(was?.repositories?.map((repository) => repository.fullName) ?? [])
    return installation.repositories
      .map((repository) => repository.fullName)
      .filter((name) => !had.has(name))
  })
}

type GitHubInstallTrip = {
  bot: BotRef
  /** `before` undefined: the same trip again (Open again). */
  opened: (destination: ConnectorBrowser, before: ConnectorGitHubInstallation[] | undefined) => void
  /** The page is in the system browser and GitHub is still being followed. */
  inSystemBrowser: boolean
  before: ConnectorGitHubInstallation[] | null
}

export function useGitHubInstallDismiss(record: GitHubInstallRecord): {
  dismiss: () => void
  onSignInStart: (attempt: Promise<void>) => void
} {
  const { bot, waiting } = record
  const connecting = useConnectorConnect(bot.hostId, 'github').status === 'waiting'
  const signInOwner = useRef<{ bot: GitHubInstallRecord['bot'] } | null>(null)
  const onSignInStart = (attempt: Promise<void>): void => {
    const owner = { bot }
    signInOwner.current = owner
    const clear = (): void => {
      if (signInOwner.current === owner) {
        signInOwner.current = null
      }
    }
    void attempt.then(clear, clear)
  }
  const dismiss = (): void => {
    // An Orca sign-in started by this setup still needs its continuation in the pill.
    if (waiting || connecting || signInOwner.current?.bot === bot) {
      minimizeGitHubInstall()
    } else {
      closeGitHubInstall()
    }
  }
  return { dismiss, onSignInStart }
}

/** The setup's trips to GitHub's install page, kept in its saved record; Orca's browser minimizes it. */
export function useGitHubInstallTrip(record: GitHubInstallRecord): GitHubInstallTrip {
  return {
    bot: record.bot,
    opened: (destination, before) => {
      const wait = awaitGitHubChange(
        record.bot.hostId,
        Number.POSITIVE_INFINITY,
        GITHUB_INSTALL_FOLLOW
      )
      tripToGitHubInstall(
        record.bot.hostId,
        destination === 'regular' ? 'system-browser' : 'orca-browser',
        wait,
        before
      )
    },
    inSystemBrowser: record.waiting && record.inSystemBrowser,
    before: record.before
  }
}

export function GitHubInstallBrowserPicker({
  trip,
  url,
  label,
  ariaLabel,
  before,
  compact = false
}: {
  trip: GitHubInstallTrip
  url: string
  label: string
  ariaLabel?: string
  before?: ConnectorGitHubInstallation[]
  compact?: boolean
}): React.JSX.Element {
  return (
    <ConnectorPageBrowserPicker
      bot={trip.bot}
      url={url}
      service="GitHub"
      label={label}
      ariaLabel={ariaLabel}
      choices={connectorBrowserChoices('cloud', { hostId: trip.bot.hostId })}
      size={compact ? 'xs' : 'default'}
      className="w-auto"
      onOpened={(destination, page) => {
        trip.opened(destination, before)
        if (page) {
          requestAnimationFrame(() => focusOpenedBrowserLink(page))
        }
      }}
    />
  )
}

/** GitHub's page is in the system browser: the dialog waits, and can open it again. */
export function GitHubFinishInBrowser({
  trip,
  url
}: {
  trip: GitHubInstallTrip
  url: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <ConnectWaiting
      label={t('bots.github.setup.finishInYourBrowser', 'Finish in your browser…')}
      action={
        <GitHubInstallBrowserPicker
          compact
          trip={trip}
          url={url}
          label={t('bots.github.setup.openAgain', 'Open again')}
        />
      }
    />
  )
}

/** The installs, a way to add more on GitHub's install page, and what the last trip there found. */
export function GitHubInstalledRepositories({
  installations,
  installUrl,
  trip,
  compact = false
}: {
  installations: ConnectorGitHubInstallation[]
  installUrl: string
  trip: GitHubInstallTrip
  /** One summary line with Manage, once the bot is on. */
  compact?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const githubAwait = useGitHubAwait(trip.bot.hostId)
  const added = addedFromGitHub(trip.before ?? [], installations)
  const headingId = useId()
  return (
    <div className="space-y-1">
      {compact ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <BookMarked className="size-4 shrink-0" />
          <span
            className="min-w-0 flex-1 truncate"
            title={installations.map(gitHubInstallationLabel).join(', ')}
          >
            {gitHubInstallationsSummary(installations)}
          </span>
          <GitHubInstallBrowserPicker
            compact
            trip={trip}
            url={installUrl}
            before={installations}
            label={t('bots.github.setup.manage', 'Manage')}
          />
        </div>
      ) : (
        <section aria-labelledby={headingId} className="space-y-1.5">
          <div className="flex h-5.5 items-center justify-between gap-2">
            <h3 id={headingId} className="text-xs font-medium text-muted-foreground">
              {t('bots.github.setup.repositories', 'Repositories')}
            </h3>
            <GitHubInstallBrowserPicker
              compact
              trip={trip}
              url={installUrl}
              before={installations}
              label={t('bots.github.setup.addShort', 'Add')}
              ariaLabel={t('bots.github.setup.addMore', 'Add repositories or an organization')}
            />
          </div>
          <GitHubRepositoryGroups installations={installations} newInstalls={added.newInstalls} />
        </section>
      )}
      {trip.inSystemBrowser ? (
        <GitHubFinishInBrowser trip={trip} url={installUrl} />
      ) : githubAwait === 'checking' ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t('bots.github.setup.checkingInstalls', 'Checking GitHub for changes…')}
        </p>
      ) : githubAwait === 'unchanged' ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t(
            'bots.github.setup.noChanges',
            'No new repositories or organizations from GitHub yet.'
          )}
        </p>
      ) : added.names.length > 0 ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Check className="size-4 shrink-0" />
          {t('bots.github.setup.added', 'Added from GitHub: {{names}}.', {
            names: added.names.join(', ')
          })}
        </p>
      ) : null}
    </div>
  )
}
