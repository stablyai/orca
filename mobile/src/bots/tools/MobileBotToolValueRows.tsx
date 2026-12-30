import { Plus } from 'lucide-react-native'
import type { BotToolDraft } from '../../../../src/shared/bots/tools/bot-tool-draft'
import { ListRow } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsSection } from '../../settings/settings-screen-frame'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** The value whose own page is open; a null index adds one. */
export type BotToolValue =
  | { kind: 'type' | 'name' | 'url' | 'command' }
  | { kind: 'arg' | 'secret'; index: number | null }

/** Edit tool's grouped list: one row per value, each opening that value's page. */
export function BotToolValueRows({
  draft,
  typeLabel,
  editable,
  onOpen
}: {
  draft: BotToolDraft
  typeLabel: string
  editable: boolean
  onOpen: (value: BotToolValue) => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const url = draft.mode === 'url'
  const secrets = url ? draft.headers : draft.env
  const open = (next: BotToolValue) => () => onOpen(next)
  const add = (title: string, onPress: () => void) => (
    <ListRow
      key="add"
      title={title}
      leading={<Plus size={18} color={colors.textMuted} />}
      disabled={!editable}
      onPress={onPress}
    />
  )
  return (
    <>
      <SettingsSection first>
        <ListRow
          key="type"
          title={t('bots.tools.serverType', 'Server type')}
          value={typeLabel}
          navigates
          disabled={!editable}
          onPress={open({ kind: 'type' })}
        />
        <ListRow
          key="name"
          title={t('bots.tools.serverName', 'Server name')}
          value={draft.name}
          navigates
          disabled={!editable}
          onPress={open({ kind: 'name' })}
        />
        {url ? (
          <ListRow
            key="url"
            title={t('bots.tools.url', 'Server URL')}
            subtitle={draft.url}
            subtitleMono
            navigates
            disabled={!editable}
            onPress={open({ kind: 'url' })}
          />
        ) : (
          <ListRow
            key="command"
            title={t('bots.tools.executable', 'Executable')}
            value={draft.command}
            navigates
            disabled={!editable}
            onPress={open({ kind: 'command' })}
          />
        )}
      </SettingsSection>
      {url ? null : (
        <SettingsSection title={t('bots.tools.args', 'Arguments')}>
          {draft.args.map((arg, index) => (
            <ListRow
              key={arg.id}
              title={arg.value || t('bots.tools.emptyArgument', 'Empty')}
              navigates
              disabled={!editable}
              onPress={open({ kind: 'arg', index })}
            />
          ))}
          {add(t('bots.tools.addArg', 'Add argument'), open({ kind: 'arg', index: null }))}
        </SettingsSection>
      )}
      <SettingsSection
        title={
          url ? t('bots.tools.headers', 'Headers') : t('bots.tools.env', 'Environment variables')
        }
      >
        {secrets.map((row, index) => (
          <ListRow
            key={row.id}
            title={row.key}
            value={
              row.value
                ? t('bots.tools.valueNew', 'New value')
                : t('bots.tools.valueSaved', 'Saved')
            }
            navigates
            disabled={!editable}
            onPress={open({ kind: 'secret', index })}
          />
        ))}
        {add(
          url
            ? t('bots.tools.addHeader', 'Add header')
            : t('bots.tools.addVariable', 'Add variable'),
          open({ kind: 'secret', index: null })
        )}
      </SettingsSection>
    </>
  )
}
