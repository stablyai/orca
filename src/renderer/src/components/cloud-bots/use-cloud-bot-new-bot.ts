// New bot's Orca Cloud branch, kept out of the dialog: the placement, its fields, and Create.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { cloudBotsFailureCopy } from './cloud-bots-call'
import { createCloudBot } from './cloud-bot-create'
import { openCloudBotPage } from './cloud-bot-page-open'
import { useCloudBotPlacement, type CloudBotPlacement } from './cloud-bot-placement'
import { useCloudBotNewBotForm, type CloudBotNewBotForm } from './use-cloud-bot-new-bot-form'
import { useCloudBotsTeamAdmin } from './use-cloud-bots-access'
import { useOrcaCloudSingleRepoReason } from '@/lib/orca-cloud/orca-cloud-project-support'

export type CloudBotNewBot = {
  /**
   * Undefined where Orca Cloud isn't offered: a bot from a link, Hand to bot, a fixed computer list,
   * or an account without `cloud.bots`. Signed out it is shown, to sign in (`placement.signIn`).
   */
  placement: CloudBotPlacement | undefined
  /** Orca Cloud is picked: its fields replace the computer's. */
  active: boolean
  /**
   * Creating a cloud bot is a team admin's (connector `admins_only`). A member still sees Orca Cloud
   * offered, with who can create one in place of the fields, so the form never fails on Create.
   */
  admin: boolean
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

export function useCloudBotNewBot(
  open: boolean,
  eligible: boolean,
  projectId?: string | null
): CloudBotNewBot {
  const placement = useCloudBotPlacement()
  // Shown but not pickable for a multi-repo project: bots run one repository for now, whatever Cloud
  // runs for workspaces.
  const unavailableReason = useOrcaCloudSingleRepoReason(projectId)
  // Offered and picked together: if the account loses cloud.bots while picked, the computer comes back.
  const offered = eligible && placement.offered
  const active = offered && placement.selected && !unavailableReason
  // Signed out, the row is still shown, to sign in, as Run on shows it.
  const shown = offered || (eligible && placement.signIn !== undefined)
  const admin = useCloudBotsTeamAdmin()
  // A member's form never loads: the repos are admins' too.
  const form = useCloudBotNewBotForm(open && active && admin)
  return {
    placement: shown ? { ...placement, unavailableReason } : undefined,
    active,
    admin,
    form,
    canCreate: ({ busy, name, readingPicture }) =>
      admin && !busy && name.length > 0 && form.ready && !readingPicture,
    create: async (name, instructions, setBusy, close) => {
      setBusy(true)
      const result = await createCloudBot({ name, instructions, form })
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
