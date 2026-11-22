// New bot's Orca Cloud branch, kept out of the dialog: the placement, its fields, and Create.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { cloudBotsFailureCopy } from './cloud-bots-call'
import { createCloudBot } from './cloud-bot-create'
import { openCloudBotPage } from './cloud-bot-page-open'
import { useCloudBotPlacement, type CloudBotPlacement } from './cloud-bot-placement'
import { useCloudBotNewBotForm, type CloudBotNewBotForm } from './use-cloud-bot-new-bot-form'
import { useContext } from 'react'
import { CloudBotTemplateContext } from './cloud-bot-template'

export type CloudBotNewBot = {
  /** Undefined where Orca Cloud isn't offered: a bot from a link, Hand to bot, a fixed computer list. */
  placement: CloudBotPlacement | undefined
  /** Orca Cloud is picked: its fields replace the computer's. */
  active: boolean
  form: CloudBotNewBotForm
  /** Whether Create can run, given the dialog's own name and picture state. */
  canCreate: (args: { busy: boolean; name: string; readingPicture: boolean }) => boolean
  /** Creates the bot and opens its page, holding the dialog busy; `close` once it exists. */
  create: (
    name: string,
    instructions: string,
    setBusy: (busy: boolean) => void,
    close: () => void
  ) => Promise<void>
  reset: () => void
}

export function useCloudBotNewBot(open: boolean, eligible: boolean): CloudBotNewBot {
  // New bot from a cloud bot's copy: starts on Orca Cloud with its settings.
  const template = useContext(CloudBotTemplateContext) ?? undefined
  const placement = useCloudBotPlacement(Boolean(template))
  // Offered and picked together: if the account loses cloud.bots while picked, the computer comes back.
  const offered = eligible && placement.offered
  const active = offered && placement.selected
  const form = useCloudBotNewBotForm(open && active, template)
  return {
    placement: offered ? placement : undefined,
    active,
    form,
    canCreate: ({ busy, name, readingPicture }) =>
      !busy && name.length > 0 && form.ready && !readingPicture,
    create: async (name, instructions, setBusy, close) => {
      setBusy(true)
      const result = await createCloudBot({ name, instructions, form, template })
        .catch(() => ({ ok: false as const, error: { code: 'unknown' as const, status: null } }))
        .finally(() => setBusy(false))
      if (!result.ok) {
        toast.error(cloudBotsFailureCopy(result.error, translate))
        return
      }
      openCloudBotPage({
        botId: result.value.botId,
        view: 'settings',
        checkId: result.value.checkId
      })
      close()
    },
    reset: () => {
      placement.setSelected(false)
      form.reset()
    }
  }
}
