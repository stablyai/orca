import { finishAnsweringOrcadUpdate } from '../../activation/orcad-answering-update-finish'
import { withManagedOrcadLifecycle } from '../orcad-managed-lifecycle'
import { managedOrcadSlot, resolveLinkedOrcadContext } from '../orcad-managed-runtime-context'

/** Best effort: whatever it leaves undone, the update check after it reports. */
export async function finishAnsweringManagedOrcadUpdate(
  userDataPath: string,
  environmentId: string
): Promise<void> {
  try {
    await withManagedOrcadLifecycle(
      userDataPath,
      environmentId,
      async ({ environment, deployment }) => {
        const context = await resolveLinkedOrcadContext(environment, deployment)
        await finishAnsweringOrcadUpdate(managedOrcadSlot(context, deployment.remotePort))
      }
    )
  } catch (error) {
    console.warn('[ssh] Could not finish an interrupted Orca server update:', error)
  }
}
