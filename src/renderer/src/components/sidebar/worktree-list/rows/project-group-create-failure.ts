import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

/** Why: throws so the name dialog stays open with the typed name. */
export function failProjectGroupCreate(): never {
  toast.error(
    translate('auto.components.sidebar.WorktreeList.groupCreateFailed', 'Failed to create group'),
    {
      description: translate(
        'auto.components.sidebar.WorktreeList.groupCreateFailedDesc',
        // Why: a null result also covers RPC timeouts, so the group may exist on the host.
        "Quibo could not confirm the new group with the project's host. Recheck the groups after reconnecting before you try again."
      )
    }
  )
  throw new Error('Project group was not created')
}
