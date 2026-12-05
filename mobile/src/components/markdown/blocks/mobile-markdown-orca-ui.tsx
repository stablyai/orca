import { createContext, useContext, type ReactNode } from 'react'
import type { Code } from 'mdast'
import { isOrcaUiFenceLanguage } from '../../../../../src/shared/native-chat/cards/orca-ui-fence'
import { renderMobileMarkdownCarouselCode } from './MobileMarkdownImageCarousel'

// A `::orca-ui{file}` line rides through the parser as a fence of this language holding the name.
export const ORCA_UI_FILE_FENCE_LANGUAGE = 'orca-ui-file'

/** Draws native cards (the chat provides it); elsewhere a card block stays code. */
export const MobileMarkdownOrcaUiContext = createContext<{
  inline: (source: string, final: boolean) => ReactNode
  file: (file: string) => ReactNode
} | null>(null)

/** A card fence: the chat's card, or `fallback` (the code block) outside a chat. */
export function MobileMarkdownOrcaUiFence({
  language,
  source,
  final,
  fallback
}: {
  language: string | null | undefined
  source: string
  final: boolean
  fallback: ReactNode
}): ReactNode {
  const render = useContext(MobileMarkdownOrcaUiContext)
  if (!render) {
    return fallback
  }
  return language === ORCA_UI_FILE_FENCE_LANGUAGE
    ? render.file(source.trim())
    : render.inline(source, final)
}

/** A fence drawn as something other than code: a card, or a finished image carousel. */
export function mobileMarkdownFenceOf(
  node: Code,
  key: number,
  {
    growing,
    renderImage,
    renderVisual
  }: {
    growing: boolean
    renderImage?: Parameters<typeof renderMobileMarkdownCarouselCode>[3]
    /** Set only for an agent's reply in a chat: the one place a card block draws as a card. */
    renderVisual?: unknown
  },
  closed: boolean,
  code: ReactNode
): ReactNode {
  if (
    renderVisual !== undefined &&
    (isOrcaUiFenceLanguage(node.lang) || node.lang === ORCA_UI_FILE_FENCE_LANGUAGE)
  ) {
    return (
      <MobileMarkdownOrcaUiFence
        key={key}
        language={node.lang}
        source={node.value}
        final={!growing || closed}
        fallback={code}
      />
    )
  }
  return !growing && closed
    ? renderMobileMarkdownCarouselCode(node.lang, node.value, key, renderImage)
    : null
}
