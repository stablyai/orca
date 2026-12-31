// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { Loader2 } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { ConnectorSetupHeader } from './connector-connect-parts'

export function ConnectorSetupCode({ code }: { code: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-center gap-2 self-stretch rounded-md bg-muted py-1 pr-1 pl-2.5">
      <code className="min-w-0 flex-1 truncate font-mono text-sm">{code}</code>
      <CopyTextButton
        text={code}
        label={t('bots.setup.copyHowToAsk', 'Copy {{text}}', { text: code })}
      />
    </div>
  )
}

/** Connected without an owner: waits for whoever sends the pair code in the chat app. */
export function ConnectorClaimStep(p: {
  connector: React.ComponentProps<typeof ConnectorSetupHeader>['connector']
  title: string
  lead: string
  code: string
  link?: React.ReactNode
  /** Why the message can't arrive now. */
  trouble?: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <ConnectorSetupHeader connector={p.connector} title={p.title} intro="" />
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{p.lead}</p>
        <ConnectorSetupCode code={p.code} />
        {p.link}
        <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="size-3 animate-spin" />
          <span>
            {p.trouble ?? t('bots.telegram.setup.claimWaiting', 'Waiting for your message…')}
          </span>
        </p>
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={p.onClose}>
          {t('bots.telegram.setup.close', 'Close')}
        </Button>
      </DialogFooter>
    </>
  )
}
