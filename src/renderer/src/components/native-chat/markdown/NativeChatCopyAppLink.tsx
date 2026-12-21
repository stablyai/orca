import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { copyAppLink, copyOnlyAppLinkLabel, isCopyOnlyAppLink } from '@/lib/clipboard/copy-app-link'
import { NativeChatMarkdownImageLinkContext } from '../media/images/native-chat-markdown-image-link-context'

function protocolCaseVariants(protocol: string): string[] {
  let variants = ['']
  for (const letter of protocol) {
    variants = variants.flatMap((prefix) => [prefix + letter, prefix + letter.toUpperCase()])
  }
  return variants
}

export const appLinkProtocols = {
  // The sanitizer compares scheme spelling exactly, but URI schemes are case-insensitive.
  schemes: ['notion', 'viking'].flatMap(protocolCaseVariants),
  accepts: isCopyOnlyAppLink
}

export function renderNativeChatCopyAppLink(
  { href, children }: { href?: string; children?: ReactNode },
  renderImages: boolean
): ReactNode {
  if (!href || !isCopyOnlyAppLink(href)) {
    return null
  }
  return (
    <NativeChatCopyAppLink copyUri={href}>
      {renderImages ? (
        children
      ) : (
        <NativeChatMarkdownImageLinkContext.Provider value={href}>
          {children}
        </NativeChatMarkdownImageLinkContext.Provider>
      )}
    </NativeChatCopyAppLink>
  )
}

function NativeChatCopyAppLink({ copyUri, children }: { copyUri: string; children: ReactNode }) {
  const t = useTranslate()
  return (
    <>
      {children}{' '}
      <Button
        type="button"
        variant="link-underlined"
        size="inlineText"
        title={copyUri}
        onClick={() => void copyAppLink(copyUri)}
      >
        {copyOnlyAppLinkLabel(t)}
      </Button>
    </>
  )
}
