// `orca bot connectors --offer github --repos`: the bot asks to listen to some repositories. A bot that
// hears every repository is limited to them; one already limited gets them added, never replaced.
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { GitHubIcon } from '@/components/icons/GitHubIcon'
import { useTranslate } from '@/i18n/use-translate'
import { setBotGitHubRepos } from '@/lib/bot-github-repos-write'
import { useBotHostHas } from '@/lib/bot-host-status'
import type { Bot } from '../../../../shared/bot-types'
import { BOTS_GITHUB_REPOS_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import {
  botGitHubRepos,
  botGitHubReposInclude
} from '../../../../shared/bots/connectors/bot-github-repos'
import { BotAppBrandLogo } from '../bots/apps/BotAppBrandLogo'
import { botErrorMessage } from '../bots/core/bot-presentation'
import { useConnectorSetup } from '../bots/connectors/ConnectorSetupDialogs'
import {
  NativeChatCardActions,
  NativeChatCardFrame,
  NativeChatCardStatus
} from './NativeChatCardFrame'

function usesExactly(bot: Bot, repos: readonly string[]): boolean {
  const chosen = botGitHubRepos(bot)
  return (
    chosen !== null &&
    chosen.length === repos.length &&
    repos.every((repo) =>
      chosen.some((entry) => entry.fullName.toLowerCase() === repo.toLowerCase())
    )
  )
}

export function NativeChatGitHubReposOffer({
  bot,
  repos
}: {
  bot: Bot
  repos: readonly string[]
}): React.JSX.Element {
  const setup = useConnectorSetup(bot)
  const [saving, setSaving] = useState(false)
  const choose = (add: boolean) => {
    setSaving(true)
    // The host refuses, writing nothing, once the choice is no longer what this card showed.
    return setBotGitHubRepos(
      bot,
      repos,
      add ? { add: true, ifCurrently: 'limited' } : { ifCurrently: 'all' }
    )
      .then(
        () => undefined,
        (error: unknown) => {
          toast.error(botErrorMessage(error))
        }
      )
      .finally(() => setSaving(false))
  }
  return (
    <GitHubReposOfferCard
      bot={bot}
      repos={repos}
      takesChoice={useBotHostHas(bot.hostId, BOTS_GITHUB_REPOS_RUNTIME_CAPABILITY)}
      saving={saving}
      onConnect={() => setup.start('github')}
      onChoose={(add) => void choose(add)}
      dialogs={setup.dialogs}
    />
  )
}

/** The card itself, given whether its host keeps the choice. */
export function GitHubReposOfferCard({
  bot,
  repos,
  takesChoice,
  saving,
  onConnect,
  onChoose,
  dialogs
}: {
  bot: Bot
  repos: readonly string[]
  takesChoice: boolean
  saving: boolean
  onConnect: () => void
  onChoose: (add: boolean) => void
  dialogs?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const current = bot.github ? botGitHubRepos(bot) : null
  const exact = usesExactly(bot, repos)
  const added = current !== null && !exact && botGitHubReposInclude(bot, repos)
  const chosen = exact || added
  // A teammate the bot is shared with sees the card; only its owner chooses.
  const owner = !bot.shareViewer
  const footer = chosen ? null : !bot.github ? (
    <NativeChatCardActions>
      <Button type="button" size="sm" onClick={onConnect}>
        {t('components.native-chat.connectorOffer.connectService', 'Connect {{service}}', {
          service: 'GitHub'
        })}
      </Button>
    </NativeChatCardActions>
  ) : takesChoice && owner ? (
    <NativeChatCardActions>
      <Button type="button" size="sm" disabled={saving} onClick={() => onChoose(current !== null)}>
        {current !== null
          ? t('components.native-chat.githubRepos.add', 'Add these')
          : t('components.native-chat.githubRepos.use', 'Use only these')}
      </Button>
    </NativeChatCardActions>
  ) : null
  return (
    <NativeChatCardFrame
      avatar={
        <span className="mt-0.5">
          <BotAppBrandLogo app={{ id: 'github', Icon: GitHubIcon }} />
        </span>
      }
      heading={t('components.native-chat.githubRepos.heading', 'GitHub repositories')}
      status={
        chosen ? (
          <NativeChatCardStatus tone="success">
            {added
              ? t('components.native-chat.githubRepos.added', 'Added')
              : t('components.native-chat.githubRepos.chosen', 'Chosen')}
          </NativeChatCardStatus>
        ) : null
      }
      title={repos.join(', ')}
      footer={footer}
    >
      <p className="mt-0.5">
        {current !== null
          ? t(
              'components.native-chat.githubRepos.bodyAdd',
              '{{bot}} asks to also listen to these repositories. It keeps the ones it has: {{current}}.',
              { bot: bot.name, current: current.map((repo) => repo.fullName).join(', ') }
            )
          : t(
              'components.native-chat.githubRepos.body',
              '{{bot}} asks to listen only to these repositories. Mentions, events and automations in its other repositories will stop reaching it.',
              { bot: bot.name }
            )}
      </p>
      {bot.github && owner && !takesChoice && !chosen ? (
        <p className="mt-0.5 text-xs text-muted-foreground">
          {t(
            'components.native-chat.githubRepos.olderHost',
            'Update Orca on the computer {{bot}} runs on to choose its repositories.',
            { bot: bot.name }
          )}
        </p>
      ) : null}
      {dialogs}
    </NativeChatCardFrame>
  )
}
