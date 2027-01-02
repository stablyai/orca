import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { HostNameBadge } from './SettingsHostBadge'

function WordWithHostBadge({
  host,
  children
}: {
  host: string
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <span className="inline-flex max-w-full items-center gap-1">
      {children}
      <HostNameBadge name={host} title={host} />
    </span>
  )
}

/** A translated sentence whose `<host>word</host>` is that word with the host's badge, kept on one line. */
export function HostSentence({ text, host }: { text: string; host: string }): React.JSX.Element {
  return (
    <Trans i18n={i18n} defaults={text} components={{ host: <WordWithHostBadge host={host} /> }} />
  )
}

/** Under a setting the host is too old to change. */
export function hostUpdateSentence(host: string, t: Translate): React.JSX.Element {
  return (
    <HostSentence
      text={t(
        'components.settings.hostScope.updateOrcaToChange',
        'To change this setting, update Orca <host>on</host>'
      )}
      host={host}
    />
  )
}
