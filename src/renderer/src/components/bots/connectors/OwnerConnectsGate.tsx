// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { isSameBot } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
import { ConnectorSetupHeader } from './connector-connect-parts'

/** An open setup ends, with all it still asks the host, once only the bot's owner may connect the app. */
export function OwnerConnectsGate(p: {
  bot: Bot
  connector: React.ComponentProps<typeof ConnectorSetupHeader>['connector']
  service: string
  onClose: () => void
  children: React.ReactNode
}): React.ReactNode {
  const t = useTranslate()
  const { name, shareViewer } = useBots().find((entry) => isSameBot(entry, p.bot)) ?? p.bot
  if (!shareViewer?.ownerConnects) {
    return p.children
  }
  const title = t('bots.lark.setup.connectBotTitle', 'Connect {{name}} to {{service}}', {
    name,
    service: p.service
  })
  return (
    <Dialog open onOpenChange={(open) => !open && p.onClose()}>
      <DialogContent surface="security" className="sm:max-w-[456px]">
        <ConnectorSetupHeader connector={p.connector} title={title} intro="" />
        <p className="text-sm text-muted-foreground">
          {t('bots.connector.ownerConnects', 'Only the owner of this bot can connect this app.')}
        </p>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={p.onClose}>
            {t('bots.telegram.setup.close', 'Close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
