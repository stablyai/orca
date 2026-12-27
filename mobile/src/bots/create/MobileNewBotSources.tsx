import { FolderInput, LayoutTemplate, Link2 } from 'lucide-react-native'
import { botImportNudge } from '../../../../src/shared/bots/create/bot-import'
import { botTemplateWord } from '../../../../src/shared/bots/create/bot-template-text'
import type { BotTemplate } from '../../../../src/shared/bots/create/bot-templates'
import { LIST_LEADING_INSET, ListRow } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsSection } from '../../settings/settings-screen-frame'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { BotImportSourcesRead } from './bot-import-host-reads'
import { MobileBotTextButton } from '../core/MobileBotTextButton'

export function MobileNewBotSources(props: {
  creating: boolean
  template: BotTemplate | null
  importRead: BotImportSourcesRead
  onTemplate: () => void
  onRemove: () => void
  onImport: () => void
  onReceive?: () => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { creating, template, importRead } = props
  if (template) {
    const name = botTemplateWord(template, 'name', t)
    return (
      <SettingsSection
        title={t('bots.new.template', 'Template')}
        trailing={
          <MobileBotTextButton
            label={t('common.remove', 'Remove')}
            accessibilityLabel={t('bots.new.removeTemplate', 'Remove template')}
            disabled={creating}
            onPress={props.onRemove}
          />
        }
      >
        <ListRow
          title={name}
          subtitle={botTemplateWord(template, 'line', t)}
          wrapTitle
          subtitleLines={0}
          accessibilityLabel={t('bots.new.changeTemplate', 'Change template, {{name}}', { name })}
          navigates
          busy={creating}
          onPress={props.onTemplate}
        />
      </SettingsSection>
    )
  }
  const nudge = importRead.status === 'ready' ? botImportNudge(importRead.sources) : null
  const subtitle = !nudge
    ? undefined
    : nudge.count === 1
      ? t('bots.import.nudgeOne', 'We found a bot in {{app}}.', { app: nudge.label })
      : t('bots.import.nudgeMany', 'We found {{count}} bots in {{app}}.', {
          count: nudge.count,
          app: nudge.label
        })
  return (
    <SettingsSection separatorInset={LIST_LEADING_INSET}>
      <ListRow
        key="template"
        leading={<LayoutTemplate size={18} color={colors.textSecondary} />}
        title={t('bots.new.fromTemplate', 'Use template')}
        wrapTitle
        navigates
        busy={creating}
        onPress={props.onTemplate}
      />
      {importRead.status === 'ready' ? (
        <ListRow
          key="import"
          leading={<FolderInput size={18} color={colors.textSecondary} />}
          title={t('bots.import.title', 'Import from another app')}
          subtitle={subtitle}
          wrapTitle
          navigates
          busy={creating}
          onPress={props.onImport}
        />
      ) : null}
      {props.onReceive ? (
        <ListRow
          key="link"
          leading={<Link2 size={18} color={colors.textSecondary} />}
          title={t('bots.share.receive.fromLink', 'From a link')}
          wrapTitle
          navigates
          busy={creating}
          onPress={props.onReceive}
        />
      ) : null}
    </SettingsSection>
  )
}
