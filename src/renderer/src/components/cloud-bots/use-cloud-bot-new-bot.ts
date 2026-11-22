// New bot's Orca Cloud branch, kept out of the dialog: the placement, its fields, and Create.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { cloudBotsFailureCopy } from './cloud-bots-call'
import { createCloudBot } from './cloud-bot-create'
import { openCloudBotPage } from './cloud-bot-page-open'
import { useCloudBotPlacement, type CloudBotPlacement } from './cloud-bot-placement'
import { useCloudBotNewBotForm, type CloudBotNewBotForm } from './use-cloud-bot-new-bot-form'

export type CloudBotNewBot = {
  /** Undefined where Orca Cloud isn't offered: a bot from a link, Hand to bot, a fixed computer list. */
  placement: CloudBotPlacement | undefined
  /** Orca Cloud is picked: its fields replace the computer's. */
  active: boolean
  form: CloudBotNewBotForm
  /** Creates the bot and opens its page; false when nothing was created. */
  submit: (name: string, instructions: string) => Promise<boolean>
  reset: () => void
}

export function useCloudBotNewBot(open: boolean, eligible: boolean): CloudBotNewBot {
  const placement = useCloudBotPlacement()
  const active = eligible && placement.selected
  const form = useCloudBotNewBotForm(open && active)
  return {
    placement: eligible && placement.offered ? placement : undefined,
    active,
    form,
    submit: async (name, instructions) => {
      const result = await createCloudBot({ name, instructions, form })
      if (!result.ok) {
        toast.error(cloudBotsFailureCopy(result.error, translate))
        return false
      }
      openCloudBotPage({
        botId: result.value.botId,
        view: 'settings',
        checkId: result.value.checkId
      })
      return true
    },
    reset: () => {
      placement.setSelected(false)
      form.reset()
    }
  }
}
