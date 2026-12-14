import { botImportNudge } from '../../../src/shared/bots/bot-import'
import { ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsSection } from '../settings/settings-screen-frame'
import type { BotImportSourcesRead } from './bot-import-host-reads'

export function MobileNewBotSources(props: {
  read: BotImportSourcesRead
  creating: boolean
  onTemplate: () => void
  onImport: () => void
  onLink: (() => void) | null
}) {
  const t = useMobileTranslation()
  const nudge = props.read.status === 'ready' ? botImportNudge(props.read.sources) : null
  return (
    <SettingsSection>
      <ListRow
        key="template"
        title={t('bots.new.fromTemplate', 'Use template')}
        navigates
        onPress={props.onTemplate}
      />
      {/* Only a computer that lists other apps' bots takes `importFrom`; an older one drops it. */}
      {props.read.status !== 'ready' ? null : (
        <ListRow
          key="import"
          title={t('bots.import.title', 'Import from another app')}
          {...(nudge
            ? {
                subtitle:
                  nudge.count === 1
                    ? t('bots.import.nudgeOne', 'We found a bot in {{app}}.', {
                        app: nudge.label
                      })
                    : t('bots.import.nudgeMany', 'We found {{count}} bots in {{app}}.', {
                        count: nudge.count,
                        app: nudge.label
                      })
              }
            : {})}
          navigates
          onPress={props.onImport}
        />
      )}
      {props.onLink ? (
        <ListRow
          key="link"
          title={t('bots.share.receive.fromLink', 'From a link')}
          navigates
          busy={props.creating}
          onPress={props.onLink}
        />
      ) : null}
    </SettingsSection>
  )
}
