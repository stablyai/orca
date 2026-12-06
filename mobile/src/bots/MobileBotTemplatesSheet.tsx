// The phone's bot templates, from New bot's "Use template": search, category pills, then the
// desktop page's rows; a tap opens the template's detail, whose Use template… prefills New bot.
import { useState } from 'react'
import { Keyboard } from 'react-native'
import { Plus } from 'lucide-react-native'
import { BottomDrawer, OptionPager, useOptionPager } from '../components/bottom-drawer/BottomDrawer'
import { useBottomDrawerModalHostBackClaim } from '../components/bottom-drawer/bottom-drawer-modal-host-scope'
import { MobileNoMatchState } from '../components/feedback/MobileStateView'
import { FilterChip } from '../components/nav-bar/FilterChip'
import { ListRow } from '../ui/components/ListRow'
import { ListSection } from '../ui/components/ListSection'
import { SearchField } from '../ui/components/SearchField'
import { SheetHeader } from '../ui/components/sheet-header'
import { ScrollView, View } from '../ui/primitives'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useBackClaim } from '../navigation/use-back-claim'
import { templateProposal, type BotProposal } from '../../../src/shared/bots/bot-proposal'
import {
  BOT_TEMPLATE_CATEGORIES,
  botTemplate,
  type BotTemplate,
  type BotTemplateCategory
} from '../../../src/shared/bots/bot-templates'
import { botTemplateGroups, botTemplateMatches } from '../../../src/shared/bots/bot-template-view'
import {
  botTemplateBotName,
  botTemplateText,
  botTemplateWord
} from '../../../src/shared/bots/bot-template-text'
import { BOT_INLINE_FACE, MobileBotAvatar } from './MobileBotAvatar'
import { MobileBotTemplateDetail } from './MobileBotTemplateDetail'
import { useBotTemplateCategoryLabel } from './mobile-bot-template-labels'

export type BotTemplatePick = { proposal: BotProposal; origin: string } | { blank: true }

export function MobileBotTemplatesSheet(props: {
  visible: boolean
  /** Names of the bots there now, so a template's name is free ("Pull request review 2"). */
  botNames: readonly string[]
  onClose: () => void
  onPick: (pick: BotTemplatePick) => void
}) {
  const t = useMobileTranslation()
  const label = useBotTemplateCategoryLabel()
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<BotTemplateCategory | null>(null)
  const pager = useOptionPager<string>()
  const detail = botTemplate(pager.page ?? undefined)
  // Back returns to the list: inside New bot's modal host Back reaches the host's claims, elsewhere BackHandler.
  useBottomDrawerModalHostBackClaim(detail ? pager.close : null)
  useBackClaim(
    detail
      ? () => {
          pager.close()
          return true
        }
      : null
  )
  const groups = botTemplateGroups(
    (template) =>
      (category === null || template.category === category) &&
      botTemplateMatches(template, query, label, (english) => botTemplateText(english, t))
  )
  const pick = (template: BotTemplate) => {
    props.onPick({
      proposal: templateProposal(template, {
        name: botTemplateBotName(template, props.botNames, t)
      }),
      origin: t('bots.templates.originTemplateNamed', 'From the {{template}} template', {
        template: botTemplateWord(template, 'name', t)
      })
    })
  }
  const pill = (value: BotTemplateCategory | null, text: string) => (
    <FilterChip
      key={value ?? 'all'}
      label={text}
      active={category === value}
      onPress={() => setCategory(value)}
    />
  )

  const main = (
    <View className="flex-1">
      <SheetHeader
        kind="picker"
        title={t('bots.templates.title', 'Bot templates')}
        onClose={props.onClose}
        closeLabel={t('components.sheetHeader.close', 'Close')}
      />
      <View className="pt-2">
        <SearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('bots.templates.search', 'Search templates')}
          clearAccessibilityLabel={t('components.searchField.clearSearch', 'Clear search')}
        />
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        className="mt-2 grow-0"
        contentContainerClassName="gap-2"
      >
        {pill(null, t('bots.templates.allCategories', 'All'))}
        {BOT_TEMPLATE_CATEGORIES.map((entry) => pill(entry, label(entry)))}
      </ScrollView>
      <ScrollView
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {groups.length === 0 ? (
          <MobileNoMatchState
            message={t('bots.templates.noMatch', 'No templates match “{{query}}”', {
              query: query.trim()
            })}
            onClear={() => setQuery('')}
          />
        ) : null}
        {groups.map((group, index) => (
          <View key={group.category} className="-mx-4">
            <ListSection first={index === 0} header={label(group.category)}>
              {group.templates.map((template) => (
                <ListRow
                  key={template.id}
                  leading={{
                    kind: 'custom',
                    node: (
                      <MobileBotAvatar
                        avatar={{ kind: 'mascot', id: template.mascot }}
                        size={BOT_INLINE_FACE}
                      />
                    ),
                    width: 40
                  }}
                  title={botTemplateWord(template, 'name', t)}
                  subtitle={botTemplateWord(template, 'line', t)}
                  subtitleLines={2}
                  navigates
                  onPress={() => {
                    // The search field stays mounted under the page, so its keyboard would cover the detail.
                    Keyboard.dismiss()
                    pager.open(template.id)
                  }}
                />
              ))}
            </ListSection>
          </View>
        ))}
        <View className="-mx-4">
          <ListSection>
            <ListRow
              title={t('bots.templates.blank', 'Blank bot')}
              subtitle={t('bots.templates.blankLine', 'Tell it what it’s for in its first chat.')}
              subtitleLines={2}
              leading={{ kind: 'tile', icon: Plus }}
              onPress={() => props.onPick({ blank: true })}
            />
          </ListSection>
        </View>
      </ScrollView>
    </View>
  )

  // A fixed height, as the sibling filterable sheets have, so filtering never resizes the sheet.
  return (
    <BottomDrawer
      visible={props.visible}
      onClose={props.onClose}
      onAfterClose={pager.forget}
      fillAvailable
      contentScrollable={false}
      dragContentToDismiss={false}
    >
      <OptionPager
        pager={pager}
        main={main}
        page={
          detail ? (
            <MobileBotTemplateDetail
              template={detail}
              onBack={pager.close}
              onUse={() => pick(detail)}
            />
          ) : null
        }
        fill
      />
    </BottomDrawer>
  )
}
