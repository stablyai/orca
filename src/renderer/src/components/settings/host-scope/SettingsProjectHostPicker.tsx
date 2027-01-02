import { Laptop, Server, Terminal } from 'lucide-react'
import { useShallow } from '@/store/shallow'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { projectRuntimeRepairSentence } from '../../../../../shared/execution-host/project-runtime-repair-message'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import { useTranslate } from '@/i18n/use-translate'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import { Badge } from '../../ui/badge'
import type { WslCheckoutRuntimeSummary } from './wsl-checkout-runtime-summary'
import {
  SettingsSearchableSelect,
  type SettingsSearchableSelectOption
} from '../form-controls/SettingsSearchableSelect'
import {
  getSettingsCheckoutFolderName,
  groupSettingsCheckoutsByHost
} from '../navigation/settings-checkout-list'
import {
  getSettingsSetupCheckoutKey,
  type SettingsProject
} from '../navigation/settings-project-list'
import {
  selectSettingsCheckoutHostLabel,
  SettingsCheckoutHostIcon
} from '../navigation/SettingsProjectNavRow'

type SettingsProjectHostPickerProps = {
  project: SettingsProject
  activeCheckout: ProjectHostSetup
  onSelect: (setup: ProjectHostSetup) => void
}

export function SettingsProjectHostPicker({
  project,
  activeCheckout,
  onSelect
}: SettingsProjectHostPickerProps): React.JSX.Element {
  const t = useTranslate()
  const hostGroups = groupSettingsCheckoutsByHost(project.setups)
  const orderedSetups = hostGroups.flat()
  const hostLabels = useAppStore(
    useShallow((state) =>
      orderedSetups.map((setup) => selectSettingsCheckoutHostLabel(state, setup, t))
    )
  )
  const labelByKey = new Map(
    orderedSetups.map((setup, index) => [getSettingsSetupCheckoutKey(setup), hostLabels[index]])
  )
  const setupByKey = new Map(
    orderedSetups.map((setup) => [getSettingsSetupCheckoutKey(setup), setup])
  )

  const options: SettingsSearchableSelectOption[] = hostGroups.flatMap((group) => {
    const folderCounts = new Map<string, number>()
    if (group.length > 1) {
      for (const setup of group) {
        const folder = getSettingsCheckoutFolderName(setup)
        folderCounts.set(folder, (folderCounts.get(folder) ?? 0) + 1)
      }
    }
    return group.map((setup) => {
      const key = getSettingsSetupCheckoutKey(setup)
      const hostLabel = labelByKey.get(key) ?? setup.hostId
      const folder = getSettingsCheckoutFolderName(setup)
      const label =
        group.length === 1
          ? hostLabel
          : (folderCounts.get(folder) ?? 0) === 1
            ? `${hostLabel} · ${folder}`
            : `${hostLabel} · ${setup.path}`
      return {
        value: key,
        label,
        icon: <SettingsCheckoutHostIcon setup={setup} />,
        keywords: [hostLabel, setup.path, setup.hostId]
      }
    })
  })

  const label = t('auto.components.settings.SettingsHostScopePicker.label', 'Host')
  const value = getSettingsSetupCheckoutKey(activeCheckout)

  return (
    <div className="flex min-w-0 items-center text-settings-detail">
      <span className="sr-only">{label}</span>
      <SettingsSearchableSelect
        compact
        ariaLabel={label}
        value={value}
        groups={[{ key: 'project-hosts', options }]}
        searchPlaceholder={t(
          'auto.components.settings.SettingsSearchableSelect.searchHosts',
          'Search hosts…'
        )}
        onValueChange={(next) => {
          const setup = setupByKey.get(next)
          if (setup) {
            onSelect(setup)
          }
        }}
      />
    </div>
  )
}

function HostKindIcon({ hostId }: { hostId: ExecutionHostId }): React.JSX.Element {
  const kind = parseExecutionHostId(hostId)?.kind
  const Icon = kind === 'local' ? Laptop : kind === 'ssh' ? Terminal : Server
  return <Icon className="size-3.5 shrink-0" aria-hidden />
}

export function SettingsSingleHostBadge(
  props: { setup: ProjectHostSetup } | { hostId: ExecutionHostId; path?: string }
): React.JSX.Element {
  const t = useTranslate()
  const setup = 'setup' in props ? props.setup : null
  const hostId = 'setup' in props ? props.setup.hostId : props.hostId
  const path = 'setup' in props ? props.setup.path : props.path
  const hostLabel = useAppStore((state) =>
    setup
      ? selectSettingsCheckoutHostLabel(state, setup, t)
      : selectExecutionHostDisplayLabel(state, hostId, { t })
  )
  const title = path ? `${hostLabel} · ${path}` : hostLabel
  return (
    <div
      className="inline-flex min-w-0 max-w-56 items-center gap-1.5 px-2 py-1 text-settings-detail text-muted-foreground"
      title={title}
    >
      {setup ? <SettingsCheckoutHostIcon setup={setup} /> : <HostKindIcon hostId={hostId} />}
      <span className="truncate">{hostLabel}</span>
    </div>
  )
}

export function SettingsWslCheckoutBadges({
  summary
}: {
  summary: WslCheckoutRuntimeSummary
}): React.JSX.Element {
  const t = useTranslate()
  const distroLabel = t('components.settings.hostScope.wslDistroBadge', 'WSL: {{distro}}', {
    distro: summary.distro
  })
  const runtimeLabel =
    summary.runtime.kind === 'wsl'
      ? t('components.settings.hostScope.wslRuntimeBadge', 'Runtime: WSL ({{distro}})', {
          distro: summary.runtime.distro
        })
      : summary.runtime.kind === 'checking'
        ? t('components.settings.hostScope.wslRuntimeCheckingBadge', 'Runtime: Checking…')
        : t('components.settings.hostScope.wslRuntimeUnknownBadge', 'Runtime: Unknown')
  const runtimeTitle =
    summary.runtime.kind === 'undetermined' && summary.runtime.repair
      ? projectRuntimeRepairSentence(summary.runtime.repair, t)
      : runtimeLabel
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge variant="hostContext" className="min-w-0 max-w-56" title={distroLabel}>
        <span className="truncate">{distroLabel}</span>
      </Badge>
      <Badge variant="hostContext" className="min-w-0 max-w-64" title={runtimeTitle}>
        <span className="truncate">{runtimeLabel}</span>
      </Badge>
    </div>
  )
}
