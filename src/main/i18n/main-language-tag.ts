// Read without the i18n runtime, whose catalogs must stay out of the headless server's bundle.
let languageTag = 'en'

export function getMainLanguageTag(): string {
  return languageTag
}

export function setMainLanguageTag(language: string): void {
  languageTag = language
}
