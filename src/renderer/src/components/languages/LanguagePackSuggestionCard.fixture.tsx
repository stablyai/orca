import { defineFixture } from '../../component-fixtures/component-fixture'
import type { LanguageOfferSummary } from './device-language-offer'
import { LanguagePackSuggestionCard } from './LanguagePackSuggestionCard'

const noop = (): void => {}
const actions = { onAccept: noop, onClose: noop }
const italian: LanguageOfferSummary = {
  locale: 'it',
  name: 'italiano',
  englishName: 'Italian',
  installed: false
}

export const suggestionCard = defineFixture({
  width: 448,
  render: () => <LanguagePackSuggestionCard offer={italian} {...actions} />
})

export const suggestionCardInstalled = defineFixture({
  width: 448,
  render: () => <LanguagePackSuggestionCard offer={{ ...italian, installed: true }} {...actions} />
})

export const suggestionCardInstalling = defineFixture({
  width: 448,
  render: () => <LanguagePackSuggestionCard offer={italian} progress="installing" {...actions} />
})

export const suggestionCardError = defineFixture({
  width: 448,
  render: () => (
    <LanguagePackSuggestionCard
      offer={italian}
      error="Couldn’t download. Check your connection."
      {...actions}
    />
  )
})

export const suggestionCardCjk = defineFixture({
  width: 448,
  render: () => (
    <LanguagePackSuggestionCard
      offer={{ locale: 'yue', name: '粵語', englishName: 'Cantonese', installed: false }}
      {...actions}
    />
  )
})

export const suggestionCardRtl = defineFixture({
  width: 448,
  render: () => (
    <LanguagePackSuggestionCard
      offer={{ locale: 'ar', name: 'العربية', englishName: 'Arabic', installed: false }}
      {...actions}
    />
  )
})

export const suggestionCardNarrow = defineFixture({
  width: 300,
  render: () => (
    <LanguagePackSuggestionCard
      offer={{
        locale: 'id',
        name: 'Bahasa Indonesia',
        englishName: 'Indonesian',
        installed: false
      }}
      {...actions}
    />
  )
})
