import { useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import { QUIBO_FACTORY_PLUGIN_KEY } from '@/components/factory-page/quibo-factory-view'
import {
  usePluginDeclaredSettings,
  type PluginDeclaredSettingsState
} from '@/components/plugins/state/use-plugin-declared-settings'
import type { QuiboComputerOption } from './quibo-shell-types'

export type QuiboAddActions = {
  /** Absent where organisations cannot be edited from here, such as on a remote computer. */
  connectOrganisation?: (trigger: HTMLElement | null) => void
  connectComputer: (trigger: HTMLElement | null) => void
}

export type QuiboAddFlow =
  | { kind: 'organisation'; settingKeys: readonly string[] }
  | { kind: 'computer' }

const FIRST_ORGANISATION_KEYS = ['engineUrl', 'engineTokenFile']
const MORE_ORGANISATIONS_KEYS = ['organisations']

function isFilled(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== ''
}

export type QuiboAddOrganisation = {
  actions: QuiboAddActions
  flow: QuiboAddFlow | null
  closeFlow: () => void
  factorySettings: PluginDeclaredSettingsState
  addButtonRef: RefObject<HTMLButtonElement | null>
  restoreFocus: (event: Event) => void
}

/** The ways to get an organisation into the shell, shared by the welcome screen and the rail's +. */
export function useQuiboAddOrganisation(computer: QuiboComputerOption): QuiboAddOrganisation {
  const [flow, setFlow] = useState<QuiboAddFlow | null>(null)
  const triggerRef = useRef<HTMLElement | null>(null)
  const addButtonRef = useRef<HTMLButtonElement | null>(null)
  const factorySettings = usePluginDeclaredSettings(QUIBO_FACTORY_PLUGIN_KEY, '')
  const { snapshot } = factorySettings

  // Why: plugin settings can only be written on this computer, never on the selected remote one.
  const editable =
    (computer.isLocal || Boolean(computer.isAllMachines)) &&
    MORE_ORGANISATIONS_KEYS.every((key) => snapshot?.settings.some((entry) => entry.key === key))
  // Why: the single-engine fields hold one organisation, so filling them again would replace it.
  const hasSaved = isFilled(snapshot?.values.engineUrl) || isFilled(snapshot?.values.organisations)

  const actions = useMemo<QuiboAddActions>(() => {
    const start = (next: QuiboAddFlow, trigger: HTMLElement | null): void => {
      triggerRef.current = trigger
      setFlow(next)
    }
    return {
      connectComputer: (trigger) => start({ kind: 'computer' }, trigger),
      ...(editable
        ? {
            connectOrganisation: (trigger) =>
              start(
                {
                  kind: 'organisation',
                  settingKeys: hasSaved ? MORE_ORGANISATIONS_KEYS : FIRST_ORGANISATION_KEYS
                },
                trigger
              )
          }
        : {})
    }
  }, [editable, hasSaved])

  const closeFlow = useCallback(() => setFlow(null), [])
  const restoreFocus = useCallback((event: Event) => {
    event.preventDefault()
    // The welcome screen's button is gone once an organisation is connected.
    const trigger = triggerRef.current
    const target = trigger?.isConnected ? trigger : addButtonRef.current
    target?.focus()
  }, [])

  return { actions, flow, closeFlow, factorySettings, addButtonRef, restoreFocus }
}
