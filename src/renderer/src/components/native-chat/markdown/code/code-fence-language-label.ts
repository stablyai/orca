import { bundledLanguagesInfo } from 'shiki/langs'
import {
  getCodeBlockLanguageLabel,
  isKnownCodeBlockLanguage
} from '@/components/editor/rich-markdown/code-blocks/rich-markdown-code-block-languages'

const CUSTOM_LANGUAGE_LABELS = new Map([
  ['arkts', 'ArkTS'],
  ['hml', 'HML']
])

/** Prefer picker labels, then highlighting names/aliases, then the original fence tag. */
export function getCodeFenceLanguageLabel(tag: string): string {
  const key = tag.trim().toLowerCase()
  // Labels for fence tags whose grammar id differs and that have no bundled catalogue entry.
  const customLabel = CUSTOM_LANGUAGE_LABELS.get(key)
  if (customLabel) {
    return customLabel
  }
  if (isKnownCodeBlockLanguage(key)) {
    return getCodeBlockLanguageLabel(key)
  }
  const info = bundledLanguagesInfo.find(
    (language) => language.id === key || language.aliases?.includes(key)
  )
  if (!info) {
    return tag
  }
  return isKnownCodeBlockLanguage(info.id) ? getCodeBlockLanguageLabel(info.id) : info.name
}
