import { useBackClaim } from '../navigation/use-back-claim'
import type { AddProjectFlow } from './use-add-project-flow'

/**
 * Android Back steps back one Add project view, as the header does. Call it from the drawer's owner, not from
 * inside the drawer: the owner's claim lands after the drawer's own dismiss claim and wins, as bot import's does.
 */
export function useAddProjectBackClaim<Tag>(flow: AddProjectFlow<Tag>): void {
  const { page } = flow
  useBackClaim(
    page === null
      ? null
      : () => {
          flow.back(page)
          return true
        }
  )
}
