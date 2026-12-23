import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { QUIBO_FACTORY_PLUGIN_KEY } from '@/components/factory-page/quibo-factory-view'
import { usePluginDeclaredSettings } from '@/components/plugins/state/use-plugin-declared-settings'
import { selectProactiveSurfaceBusy } from '@/store/onboarding/onboarding-settled-gate'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { OrganisationDraft } from '../../../../shared/quibo/organisation-entries'
import { useQuiboOnboardingMemory, type QuiboOnboardingMemory } from './quibo-onboarding-progress'
import type { QuiboShellState } from './use-quibo-shell-state'

export type QuiboAddActions = {
  /** Absent where organisations cannot be edited from here, such as on a remote computer. */
  connectOrganisation?: (trigger: HTMLElement | null) => void
  connectComputer: (trigger: HTMLElement | null) => void
  /** The setup was started and left before its end. */
  setupStarted: boolean
}

export type QuiboAddFlow = 'organisation' | 'computer'

const EMPTY_DRAFT: OrganisationDraft = { name: '', engineUrl: '', engineTokenFile: '' }

export type QuiboAddOrganisation = {
  actions: QuiboAddActions
  /** This computer's saved plugin settings; null where they cannot be changed from here. */
  savedSettings: Readonly<Record<string, unknown>> | null
  flow: QuiboAddFlow | null
  /** `finished` ends the setup; without it the next visit continues there. */
  closeFlow: (finished?: boolean) => void
  memory: QuiboOnboardingMemory
  /** What was typed for a new organisation. Kept in memory only, until the setup closes. */
  draft: OrganisationDraft
  setDraft: (draft: OrganisationDraft) => void
  addButtonRef: RefObject<HTMLButtonElement | null>
  restoreFocus: (event: Event) => void
}

/** The ways to get an organisation into the shell, shared by the welcome screen and the rail's +. */
export function useQuiboAddOrganisation(
  {
    activeComputer: computer,
    noOrganisation
  }: Pick<QuiboShellState, 'activeComputer' | 'noOrganisation'>,
  settingsOpen: boolean
): QuiboAddOrganisation {
  const [flow, setFlow] = useState<QuiboAddFlow | null>(null)
  const [draft, setDraft] = useState(EMPTY_DRAFT)
  const triggerRef = useRef<HTMLElement | null>(null)
  const addButtonRef = useRef<HTMLButtonElement | null>(null)
  const memory = useQuiboOnboardingMemory()
  const { leave } = memory
  // Why: on a new profile the first read can come before the plugin is on.
  const [pluginChanges, setPluginChanges] = useState(0)
  useEffect(
    () => window.api?.plugins?.onChanged?.(() => setPluginChanges((count) => count + 1)),
    []
  )
  const { snapshot } = usePluginDeclaredSettings(
    QUIBO_FACTORY_PLUGIN_KEY,
    `${pluginChanges}:${noOrganisation}`
  )
  const busy = useAppStoreFields(
    ['contextualToursOnboardingVisible', 'activeContextualTourId', 'activeModal'],
    selectProactiveSurfaceBusy
  )

  // Why: plugin settings can only be written on this computer, never on the selected remote one.
  const editable =
    (computer.isLocal || Boolean(computer.isAllMachines)) &&
    Boolean(snapshot?.settings.some((entry) => entry.key === 'organisations'))

  // First run. Orca's own welcome goes first; this one follows once that has closed.
  if (flow === null && noOrganisation && editable && !memory.seen && !busy && !settingsOpen) {
    setFlow('organisation')
  }

  const setupStarted = memory.progress !== null
  const actions = useMemo<QuiboAddActions>(() => {
    const start = (next: QuiboAddFlow, trigger: HTMLElement | null): void => {
      triggerRef.current = trigger
      setFlow(next)
    }
    return {
      setupStarted,
      connectComputer: (trigger) => start('computer', trigger),
      ...(editable ? { connectOrganisation: (trigger) => start('organisation', trigger) } : {})
    }
  }, [editable, setupStarted])

  const closeFlow = useCallback(
    (finished = false) => {
      if (flow === 'organisation') {
        leave(finished)
        setDraft(EMPTY_DRAFT)
      }
      setFlow(null)
    },
    [flow, leave]
  )
  const restoreFocus = useCallback((event: Event) => {
    event.preventDefault()
    // The welcome screen's button is gone once an organisation is connected.
    const trigger = triggerRef.current
    const target = trigger?.isConnected ? trigger : addButtonRef.current
    target?.focus()
  }, [])

  return {
    actions,
    savedSettings: editable ? (snapshot?.values ?? null) : null,
    flow,
    closeFlow,
    memory,
    draft,
    setDraft,
    addButtonRef,
    restoreFocus
  }
}
