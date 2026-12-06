// A template's detail, pushed inside the templates sheet as the desktop panel shows it; Use template… prefills New bot.
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Button } from '../ui/components/Button'
import { Text } from '../ui/components/Text'
import { cn, ScrollView, View } from '../ui/primitives'
import { BOT_CONNECTOR_NAMES, type BotTemplate } from '../../../src/shared/bots/bot-templates'
import {
  botTemplateEventWords,
  botTemplateScheduleWords,
  botTemplateSkillLine,
  botTemplateSkillName,
  botTemplateWord
} from '../../../src/shared/bots/bot-template-text'
import { BOT_HERO_FACE, MobileBotAvatar } from './MobileBotAvatar'
import { useBotTemplateCategoryLabel } from './mobile-bot-template-labels'

/** A section's name over its text: footnote muted, as ListSection's header. */
function SectionTitle({ children }: { children: string }) {
  return (
    <View className="px-4 pt-6 pb-2">
      <Text variant="footnote" tone="muted" accessibilityRole="header" numberOfLines={1}>
        {children}
      </Text>
    </View>
  )
}

/** Body copy on the sheet, as an empty state's. */
function Body({ children, className }: { children: string; className?: string }) {
  return (
    <Text variant="subhead" className={cn('mt-1', className)}>
      {children}
    </Text>
  )
}

export function MobileBotTemplateDetail(props: {
  template: BotTemplate
  onBack: () => void
  onUse: () => void
}) {
  const t = useMobileTranslation()
  const label = useBotTemplateCategoryLabel()
  const { template } = props
  return (
    <View className="flex-1 bg-popover">
      <SheetHeader
        title={botTemplateWord(template, 'name', t)}
        subtitle={t('bots.templates.byOrca', '{{category}} · by Orca', {
          category: label(template.category)
        })}
        onBack={{
          label: t('bots.templates.backToTemplates', 'Back to templates'),
          onPress: props.onBack
        }}
      />
      <ScrollView className="flex-1" showsVerticalScrollIndicator={false}>
        <View className="items-center pb-2">
          <MobileBotAvatar avatar={{ kind: 'mascot', id: template.mascot }} size={BOT_HERO_FACE} />
        </View>
        <Body className="text-center">{botTemplateWord(template, 'line', t)}</Body>
        <View className="mt-3">
          <Button
            size="lg"
            label={t('bots.templates.useTemplate', 'Use template…')}
            onPress={props.onUse}
          />
        </View>
        <View className="mt-3 rounded-lg border border-separator p-3">
          {(['example1', 'example2'] as const).map((field) => (
            <Body key={field}>{botTemplateWord(template, field, t)}</Body>
          ))}
        </View>
        <SectionTitle>{t('bots.templates.firstChat', 'What it does first')}</SectionTitle>
        <Body className="px-4">{botTemplateWord(template, 'firstChat', t)}</Body>
        {template.needsSetup ? (
          <>
            <SectionTitle>{t('bots.templates.needsSetup', 'Needs setup')}</SectionTitle>
            <Body className="px-4">{botTemplateWord(template, 'needsSetup', t)}</Body>
          </>
        ) : null}
        <SectionTitle>{t('bots.templates.comesWith', 'Comes with')}</SectionTitle>
        <ListGroup>
          {template.skills.map((skill) => (
            <ListRow
              key={`skill:${skill}`}
              title={botTemplateSkillName(skill, t)}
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
        <Text variant="footnote" tone="muted" className="mt-2 px-4">
          {t(
            'bots.templates.comesWithNote',
            'Schedules start turned off. Automations and connectors are set up in its first chat, once you pick the repo or channel.'
          )}
        </Text>
      </ScrollView>
    </View>
  )
}
