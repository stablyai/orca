import { useMemo } from 'react'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel,
  type ExecutionHostLabelState
} from '@/runtime/hosts/display/execution-host-display-label'
import {
  getSettingsCheckoutFolderName,
  getSettingsCheckoutHostId,
  getSettingsProjectNameSuffixes
} from './settings-checkout-list'
import { getSettingsSetupCheckoutKey } from './settings-project-list'

export function selectSettingsCheckoutHostLabel(
  state: ExecutionHostLabelState,
  setup: ProjectHostSetup,
  t: Translate
): string {
  const hostId = getSettingsCheckoutHostId(setup)
  const label = selectExecutionHostDisplayLabel(state, hostId, {
    sshEnvironmentId: setup.runtimeOwnerEnvironmentId,
    t
  })
  return parseExecutionHostId(hostId)?.kind === 'ssh' && hostId !== setup.hostId
    ? t('auto.components.settings.RepositoryPane.nestedHostLabel', '{{value0}} via {{value1}}', {
        value0: label,
        value1: selectExecutionHostDisplayLabel(state, setup.hostId, { t })
      })
    : label
}

const EMPTY_SETUPS: readonly ProjectHostSetup[] = []

export function useSettingsCheckoutLabels(setups: readonly ProjectHostSetup[] = EMPTY_SETUPS) {
  const t = useTranslate()
  const hosts = useAppStoreFields(
    EXECUTION_HOST_LABEL_FIELDS,
    useShallow((state) => setups.map((setup) => selectSettingsCheckoutHostLabel(state, setup, t)))
  )
  return useMemo(() => {
    const counts = new Map<string, number>()
    const entries = setups.map((setup, index) => {
      const title =
        setup.displayName.trim() || getSettingsCheckoutFolderName(setup).trim() || hosts[index]
      counts.set(title, (counts.get(title) ?? 0) + 1)
      return { id: getSettingsSetupCheckoutKey(setup), title, setup, host: hosts[index] }
    })
    const suffixes = getSettingsProjectNameSuffixes(
      entries.filter(({ title }) => (counts.get(title) ?? 0) > 1)
    )
    // A generated label can itself be another checkout's literal name.
    const reserved = new Set<string>()
    const repeated = new Set<string>()
    const labels = entries.map(({ id, title, setup, host }) => {
      const suffix = suffixes.get(id)
      const label = suffix ? `${title} · ${suffix}` : title
      if (reserved.has(label)) {
        repeated.add(label)
      }
      reserved.add(label)
      return { setup, title, host, suffix, label }
    })
    const nextNumber = new Map<string, number>()
    return new Map(
      labels.map(({ setup, title, host, suffix, label }) => {
        const location = `${host} · ${setup.path}`
        if (suffix === undefined || !repeated.has(label)) {
          return [setup, { label, host, includesHost: suffix === host || suffix === location }]
        }
        const base = `${title} · ${location}`
        let unique = base
        let number = nextNumber.get(base) ?? 1
        while (reserved.has(unique)) {
          unique = `${base} (${number++})`
        }
        nextNumber.set(base, number)
        reserved.add(unique)
        return [setup, { label: unique, host, includesHost: true }]
      })
    )
  }, [setups, hosts])
}
