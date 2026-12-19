import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { copyAppLink, copyOnlyAppLinkLabel } from '@/lib/clipboard/copy-app-link'

export function NativeChatCopyAppLink({
  copyUri,
  children
}: {
  copyUri: string
  children: ReactNode
}) {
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
