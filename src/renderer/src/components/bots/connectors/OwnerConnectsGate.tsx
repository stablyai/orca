// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { isSameBot } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
import { ConnectorSetupHeader } from './connector-connect-parts'

/** What an Admin of a team's bot reads in place of connecting its apps; null for everybody else. */
export function useOwnerConnectsNote(viewer: Bot['shareViewer']): string | null {
  const t = useTranslate()
  const isAdmin = viewer?.role === 'admin' || viewer?.role === 'owner'
  return viewer?.ownerConnects && isAdmin
    ? t('bots.connector.ownerConnects', 'Only the owner of this bot can connect this app.')
    : null
}

/** An open setup ends, with all it still asks the host, once an Admin leaves connecting the app to the owner. */
export function OwnerConnectsGate(p: {
  bot: Bot
  connector: React.ComponentProps<typeof ConnectorSetupHeader>['connector']
  service: string
  onClose: () => void
  children: React.ReactNode
}): React.ReactNode {
  const t = useTranslate()
  const { name, shareViewer } = useBots().find((entry) => isSameBot(entry, p.bot)) ?? p.bot
  const note = useOwnerConnectsNote(shareViewer)
  if (!note) {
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
        <p className="text-sm text-muted-foreground">{note}</p>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={p.onClose}>
            {t('bots.telegram.setup.close', 'Close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
