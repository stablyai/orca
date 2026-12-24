import { useCallback, useMemo } from 'react'
import type { QuiboSectionId } from './quibo-shell-types'
import type { QuiboShellState } from './use-quibo-shell-state'

/**
 * Switching organisation swaps the whole view: same section, but at its root, with only the
 * new organisation's data. No agent session, ticket or app page of the old one stays open.
 * `orgSwitchState` is the shell state with this switch in place of the plain one, for the
 * command palette.
 */
export function useQuiboOrgSwitch(
  state: QuiboShellState,
  goToSection: (section: QuiboSectionId) => void
): { selectOrg: (orgName: string) => void; orgSwitchState: QuiboShellState } {
  const selectOrg = useCallback(
    (orgName: string) => {
      const changed = orgName !== state.activeOrg?.name
      state.selectOrg(orgName)
      if (changed) {
        goToSection(state.section)
      }
    },
    [state, goToSection]
  )
  const orgSwitchState = useMemo(() => ({ ...state, selectOrg }), [state, selectOrg])
  return { selectOrg, orgSwitchState }
}
