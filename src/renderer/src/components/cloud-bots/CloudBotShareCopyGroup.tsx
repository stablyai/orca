// A cloud bot's "Share a copy": a new bot from its instructions and settings, as a file or straight
// into New bot. The instructions go word for word, so the sharer reads and edits them first. A copy
// never gives access to this bot; Who can does.
import React, { useState } from 'react'
import { toast } from 'sonner'
import { Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { PolicyInput } from '../../../../shared/cloud-bots/cloud-bots-policy-wire'
import { useTranslate } from '@/i18n/use-translate'
import type { GetBotResponse } from '../../../../shared/cloud-bots/cloud-bots-wire'
import { SettingsInsetGroup, SettingsInsetRow } from '../bots/settings-view/BotSettingsRows'
import { NewBotDialog } from '../bots/NewBotDialog'
import {
  cloudBotTemplate,
  cloudBotTemplateFile,
  cloudBotTemplateFileName,
  CloudBotTemplateContext,
  type CloudBotTemplate
} from './cloud-bot-template'

async function exportTemplate(template: CloudBotTemplate): Promise<boolean> {
  const saved = await window.api.fs.saveDownloadedFile({
    suggestedName: cloudBotTemplateFileName(template.name),
    content: `${JSON.stringify(cloudBotTemplateFile(template), null, 2)}\n`,
    encoding: 'utf8'
  })
  return !saved.canceled
}

function ShareCopyDialog({
  bot,
  onClose,
  onNewBot
}: {
  bot: GetBotResponse
  onClose: () => void
  onNewBot: (template: CloudBotTemplate) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [instructions, setInstructions] = useState(bot.policy.instructions)
  const [checkCommand, setCheckCommand] = useState(bot.policy.checkCommand ?? '')
  const [exporting, setExporting] = useState(false)
  // The same limits a policy has, so an edited copy is one New bot or the server accepts.
  const valid =
    PolicyInput.shape.instructions.safeParse(instructions).success &&
    PolicyInput.shape.checkCommand.safeParse(checkCommand).success
  const template = (): CloudBotTemplate => {
    const { name, harness, budgets, publish } = cloudBotTemplate(bot)
    const command = checkCommand.trim()
    return {
      name,
      harness,
      budgets,
      publish,
      instructions,
      ...(command ? { checkCommand: command } : {})
    }
  }
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {t('cloudBots.share.dialogTitle', 'Share a copy of {{name}}', { name: bot.bot.name })}
          </DialogTitle>
          <DialogDescription>
            {t(
              'cloudBots.share.dialogDescription',
              'The copy gets these instructions and check command word for word, with its model, limits and PR settings. Remove anything others shouldn’t see, such as repo names, internal hosts, paths or people.'
            )}
          </DialogDescription>
        </DialogHeader>
        <Textarea
          rows={10}
          value={instructions}
          aria-label={t('cloudBots.share.instructions', 'Instructions')}
          variant="code"
          className="max-h-[50vh]"
          aria-invalid={!PolicyInput.shape.instructions.safeParse(instructions).success}
          onChange={(event) => setInstructions(event.target.value)}
        />
        {bot.policy.checkCommand ? (
          <Input
            value={checkCommand}
            aria-label={t('cloudBots.share.checkCommand', 'Check command')}
            aria-invalid={!PolicyInput.shape.checkCommand.safeParse(checkCommand).success}
            variant="code"
            onChange={(event) => setCheckCommand(event.target.value)}
          />
        ) : null}
        {valid ? null : (
          <p role="alert" className="text-xs text-destructive">
            {t('cloudBots.share.tooLong', 'Too long for a bot. Shorten it to share a copy.')}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          {t(
            'cloudBots.share.leftOut',
            'Never included: the repo, environment, login, secrets, network hosts, routes and access.'
          )}
        </p>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('cloudBots.share.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={exporting || !valid}
            onClick={() => {
              setExporting(true)
              void exportTemplate(template())
                .then((saved) => {
                  if (saved) {
                    toast.success(t('cloudBots.share.exported', 'Exported'))
                    onClose()
                  }
                })
                .catch(() =>
                  toast.error(t('cloudBots.share.exportFailed', 'Couldn’t save the file.'))
                )
                .finally(() => setExporting(false))
            }}
          >
            {t('cloudBots.share.exportFile', 'Export to file…')}
          </Button>
          <Button type="button" disabled={!valid} onClick={() => onNewBot(template())}>
            {t('cloudBots.share.newBotFrom', 'New bot from this')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function CloudBotShareCopyGroup({ bot }: { bot: GetBotResponse }): React.JSX.Element {
  const t = useTranslate()
  const [reviewing, setReviewing] = useState(false)
  const [copy, setCopy] = useState<CloudBotTemplate | null>(null)
  return (
    <>
      <SettingsInsetGroup
        title={t('bots.settingsView.shareCopy', 'Share a copy')}
        foot={t(
          'cloudBots.share.copyOnlyFoot',
          'A copy is a new bot with its own repo, login and access. It doesn’t give access to this bot; Who can does.'
        )}
      >
        <SettingsInsetRow
          icon={<Copy />}
          title={t('cloudBots.share.copyTitle', 'A new bot from this one')}
          detail={t(
            'cloudBots.share.copyDetail',
            'Its instructions, model, limits and PR settings, as a file or in New bot'
          )}
          wrapDetail
          wrapEnd
          end={
            <Button type="button" variant="outline" size="sm" onClick={() => setReviewing(true)}>
              {t('cloudBots.share.review', 'Share a copy…')}
            </Button>
          }
        />
      </SettingsInsetGroup>
      {reviewing ? (
        <ShareCopyDialog
          bot={bot}
          onClose={() => setReviewing(false)}
          onNewBot={(template) => {
            setReviewing(false)
            setCopy(template)
          }}
        />
      ) : null}
      {copy ? (
        <CloudBotTemplateContext.Provider value={copy}>
          <NewBotDialog
            open
            onOpenChange={(open) => (open ? undefined : setCopy(null))}
            initialName={t('cloudBots.share.copyName', '{{name}} copy', { name: copy.name })}
            initialPurpose={copy.instructions}
          />
        </CloudBotTemplateContext.Provider>
      ) : null}
    </>
  )
}
