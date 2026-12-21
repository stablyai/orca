import { useCallback, useEffect, useState } from 'react'
import { appStoreActions } from '@/store/actions'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type { OrgSwitcherProps } from './OrgSwitcher'

const PLUGIN_COMMAND = { pluginKey: 'quibo.quibo-factory', commandId: 'switch-organisation' }
const POLL_MS = 5000
const DEFAULT_ORG = 'Default org'

type Organisations = Pick<OrgSwitcherProps, 'names' | 'active' | 'sample'>

function parseOrganisations(value: unknown): Organisations | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const names: unknown = Reflect.get(value, 'names')
  const active: unknown = Reflect.get(value, 'active')
  const sample: unknown = Reflect.get(value, 'sample')
  if (!Array.isArray(names) || typeof active !== 'string') {
    return null
  }
  return {
    names: names.filter((name): name is string => typeof name === 'string'),
    active,
    sample: sample === true
  }
}

async function callOrganisations(args: Record<string, unknown>): Promise<Organisations | null> {
  try {
    return parseOrganisations(await window.api.plugins.invokeCommand({ ...PLUGIN_COMMAND, args }))
  } catch {
    // Plugin absent or disabled: no switcher.
    return null
  }
}

/** Org list and selection of the Factory plugin, or undefined while it has none to offer. */
export function useFactoryOrganisations(enabled: boolean): OrgSwitcherProps | undefined {
  const [current, setCurrent] = useState<Organisations | null>(null)

  useEffect(() => {
    if (!enabled) {
      return
    }
    let cancelled = false
    const refresh = async (): Promise<void> => {
      const next = await callOrganisations({ op: 'list' })
      if (!cancelled && next) {
        setCurrent(next)
      }
    }
    void refresh()
    const uninstall = installWindowVisibilityInterval({
      run: () => void refresh(),
      intervalMs: POLL_MS,
      slowWhileUnfocused: true
    })
    const unsubscribe = window.api.plugins.onSettingsChanged?.((change) => {
      if (change.pluginKey === PLUGIN_COMMAND.pluginKey) {
        void refresh()
      }
    })
    return () => {
      cancelled = true
      uninstall()
      unsubscribe?.()
    }
  }, [enabled])

  const onSwitch = useCallback((name: string) => {
    void callOrganisations({ op: 'switch', name }).then((next) => {
      if (next) {
        setCurrent(next)
      }
    })
  }, [])

  if (!enabled || !current) {
    return undefined
  }
  const active = current.active || DEFAULT_ORG
  return { ...current, active, onSwitch, onAddOrg: appStoreActions.openPluginsPage }
}
