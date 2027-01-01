// A template's detail, pushed inside the templates sheet as the desktop panel shows it; Use template… prefills New bot.
import { useRef } from 'react'
import { ScrollView, Text, View, type ScrollViewInstance } from 'react-native'
import { SheetTopFade } from '../../components/bottom-drawer/sheet-top-fade'
import {
  LIST_ROW_PADDING,
  ListGroup,
  ListRow,
  SectionHeader
} from '../../components/list/ListGroup'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { BOT_CONNECTOR_NAMES, type BotTemplate } from '#shared/bots/create/bot-templates'
import {
  botTemplateEventWords,
  botTemplateScheduleWords,
  botTemplateSkillLine,
  botTemplateSkillName,
  botTemplateWord
} from '#shared/bots/create/bot-template-text'
import { BOT_HERO_FACE, MobileBotAvatar } from '../avatars/MobileBotAvatar'
import { MobileBotFormHeader } from '../core/MobileBotFormHeader'
import { useBotTemplateCategoryLabel } from './mobile-bot-template-labels'

export function MobileBotTemplateDetail(props: {
  template: BotTemplate
  onBack: () => void
  onUse: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const label = useBotTemplateCategoryLabel()
  const { template } = props
  const page = useRef<ScrollViewInstance>(null)
  return (
    <View style={styles.page}>
      <MobileBotFormHeader
        title={botTemplateWord(template, 'name', t)}
        subtitle={t('bots.templates.byOrca', '{{category}} · by Orca', {
          category: label(template.category)
        })}
        onBack={{
          label: t('bots.templates.backToTemplates', 'Back to templates'),
          onPress: props.onBack
        }}
      />
      <SheetTopFade list={page} />
      <ScrollView ref={page} style={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.picture}>
          <MobileBotAvatar avatar={{ kind: 'mascot', id: template.mascot }} size={BOT_HERO_FACE} />
        </View>
        <Text style={[styles.body, styles.line]}>{botTemplateWord(template, 'line', t)}</Text>
        <View style={styles.use}>
          <SheetPrimaryButton
            label={t('bots.templates.useTemplate', 'Use template…')}
            onPress={props.onUse}
          />
        </View>
        <SectionHeader title={t('bots.templates.exampleReply', 'Example reply')} />
        <View style={styles.example}>
          {(['example1', 'example2'] as const).map((field) => (
            <Text key={field} style={styles.body}>
              {botTemplateWord(template, field, t)}
            </Text>
          ))}
        </View>
        <SectionHeader title={t('bots.templates.firstChat', 'What it does first')} />
        <Text style={[styles.body, styles.inset]}>{botTemplateWord(template, 'firstChat', t)}</Text>
        {template.needsSetup ? (
          <>
            <SectionHeader title={t('bots.templates.needsSetup', 'Needs setup')} />
            <Text style={[styles.body, styles.inset]}>
              {botTemplateWord(template, 'needsSetup', t)}
            </Text>
          </>
        ) : null}
        <SectionHeader title={t('bots.templates.comesWith', 'Comes with')} />
        <ListGroup>
          {template.skills.map((skill) => (
            <ListRow
              key={`skill:${skill}`}
              title={botTemplateSkillName(skill, t)}
              wrapTitle
              subtitle={botTemplateSkillLine(skill, t)}
              subtitleLines={0}
            />
          ))}
          {template.schedules.map((schedule) => {
            const words = botTemplateScheduleWords(template, schedule, t)
            return (
              <ListRow
                key={`schedule:${schedule.id}`}
                title={words.when}
                wrapTitle
                subtitle={words.what}
                subtitleLines={0}
                value={t('bots.templates.stateOff', 'Off')}
              />
            )
          })}
          {template.events.map((event) => {
            const parts = botTemplateEventWords(template, event, t)
            return (
              <ListRow
                key={`event:${event.id}`}
                title={parts.trigger}
                wrapTitle
                {...(parts.action ? { subtitle: parts.action } : {})}
                subtitleLines={0}
                value={t('bots.templates.stateFirstChat', 'First chat')}
              />
            )
          })}
          {template.connectors.map((kind) => (
            <ListRow
              key={`connector:${kind}`}
              title={BOT_CONNECTOR_NAMES[kind]}
              value={t('bots.templates.stateNotConnected', 'Not connected')}
            />
          ))}
        </ListGroup>
        <Text style={[styles.note, styles.inset]}>
          {t(
            'bots.templates.comesWithNote',
            'Schedules start turned off. Automations and connectors are set up in its first chat, once you pick the repo or channel.'
          )}
        </Text>
      </ScrollView>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  page: { flex: 1, backgroundColor: colors.sheetSurface },
  scroll: { flex: 1 },
  picture: { alignItems: 'center', paddingBottom: spacing.sm },
  body: { ...type.emptyBody, color: colors.textPrimary, marginTop: spacing.xs },
  line: { textAlign: 'center' },
  inset: { paddingHorizontal: LIST_ROW_PADDING },
  note: { ...type.footnote, color: colors.textMuted, marginTop: spacing.sm },
  example: {
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    borderRadius: radii.surface,
    padding: spacing.md
  },
  use: { marginTop: spacing.md }
}))
