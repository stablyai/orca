// As the desktop's GhSignedOutLine and GitHubWorksAsLine: the one line a bot's GitHub page adds about
// whose name it works under, or that gh is signed out on the computer it runs on.
import { Text, View } from 'react-native'
import type { GitHubWorksAs } from '#shared/connectors/connector-works-as'
import { joinSentences } from '#shared/text/sentence-joining'
import { MobileSourceCopyButton } from '../../components/code-presentation/MobileSourceCopyButton'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

export const GH_AUTH_LOGIN = 'gh auth login'

export function gitHubWorksAsText(
  worksAs: GitHubWorksAs,
  host: string,
  bot: string,
  t: ReturnType<typeof useMobileTranslation>
): string {
  if (worksAs.kind === 'stopped') {
    return t(
      'bots.github.worksAs.stopped',
      'The sign-in of @{{name}} stopped working. {{bot}} does no GitHub work until it is connected again.',
      { name: worksAs.name, bot }
    )
  }
  if (worksAs.kind === 'account' && worksAs.connected) {
    return t('bots.github.worksAs.connected', 'Works as @{{name}}.', { name: worksAs.name })
  }
  if (worksAs.kind === 'account') {
    return t('bots.github.worksAs.account', 'Works as @{{name}}, from gh on {{host}}.', {
      name: worksAs.name,
      host
    })
  }
  if (worksAs.kind === 'none') {
    return t('bots.github.worksAs.none', '{{bot}} can’t work on GitHub on {{host}} yet.', {
      bot,
      host
    })
  }
  if (worksAs.onTeam) {
    return t('bots.github.worksAs.appTeam', 'Works as orca-bots.')
  }
  if (worksAs.pushesAsPerson) {
    return joinSentences([
      t('bots.github.worksAs.appTeam', 'Works as orca-bots.'),
      t(
        'bots.github.setup.pushesOnHost',
        '{{name}} pushes code from {{host}} with its git login.',
        { name: bot, host }
      )
    ])
  }
  return worksAs.canSignIn
    ? t(
        'bots.github.worksAs.app',
        'Works as orca-bots. Run gh auth login on {{host}} to work as yourself.',
        { host }
      )
    : t(
        'bots.github.worksAs.appNoGh',
        'Works as orca-bots. It needs gh on {{host}} to open pull requests.',
        { host }
      )
}

export function MobileGitHubSignInLine({
  worksAs,
  host,
  bot
}: {
  /** Under whose name the bot works, where its host says. */
  worksAs: GitHubWorksAs | undefined
  /** The computer's name: on the phone, "this computer" would be the phone. */
  host: string
  /** The bot's name. */
  bot: string
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const text = worksAs
    ? gitHubWorksAsText(worksAs, host, bot, t)
    : t('bots.github.ghSignedOut.line', 'gh is signed out on {{host}}. Run gh auth login there.', {
        host
      })
  return (
    <View style={styles.line}>
      {worksAs && worksAs.kind !== 'stopped' ? null : <View style={styles.dot} />}
      <Text style={styles.text}>{text}</Text>
      {!worksAs || (worksAs.kind === 'bot' && worksAs.canSignIn && !worksAs.pushesAsPerson) ? (
        <MobileSourceCopyButton
          text={GH_AUTH_LOGIN}
          accessibilityLabel={t('bots.github.ghSignedOut.copy', 'Copy {{text}}', {
            text: GH_AUTH_LOGIN
          })}
        />
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm - 2,
    // As SettingsNote.
    paddingHorizontal: LIST_ROW_PADDING,
    paddingTop: spacing.sm
  },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.statusAmber },
  text: { flexShrink: 1, fontSize: 13, lineHeight: 18, color: colors.textSecondary }
}))
