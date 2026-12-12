import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

export function SetupCommand({ command }: { command: string }): React.JSX.Element {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  return (
    <>
      <code className="text-xs wrap-anywhere">{command}</code>
      <Button
        variant="secondary"
        size="xs"
        onClick={() => {
          void window.api.ui
            .writeClipboardText(command)
            .then(() => setCopied(true))
            .catch(() => toast.error(t('accounts.copyFailed', 'Could not copy command')))
        }}
      >
        {copied
          ? t('accounts.managedData.copied', 'Copied')
          : t('accounts.copyCommand', 'Copy command')}
      </Button>
    </>
  )
}
