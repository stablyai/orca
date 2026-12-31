import { useMemo } from 'react'
import { Laptop, Server, Terminal, type LucideIcon } from 'lucide-react'
import { useShallow } from '@/store/shallow'
import type { ProjectHostSetup } from '#shared/project/project-types'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { cn } from '@/lib/class-names'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import type { SettingsProject } from './settings-project-list'
import {
  countSettingsCheckoutMachines,
  formatSettingsCheckoutMachineList,
  getSettingsCheckoutHostId,
  getSettingsCheckoutMachineKind,
  groupSettingsCheckoutsByHost,
  type SettingsCheckoutMachineKind
} from './settings-checkout-list'

type CheckoutHostKind = 'local' | 'ssh' | 'runtime'
export const CHECKOUT_HOST_KIND_ICONS: Record<CheckoutHostKind, LucideIcon> = {
  local: Laptop,
  ssh: Terminal,
  runtime: Server
}
const MACHINE_KIND_ICONS: Record<SettingsCheckoutMachineKind, LucideIcon> = {
  local: Laptop,
  remote: Server
}

export function getCheckoutHostKind(setup: ProjectHostSetup): CheckoutHostKind {
  return parseExecutionHostId(getSettingsCheckoutHostId(setup))?.kind ?? 'runtime'
}

export function hasMultipleSettingsCheckouts(project: SettingsProject | undefined): boolean {
  return !!project && project.setups.length > 1
}

export function selectSettingsCheckoutHostLabel(
  state: Pick<AppState, (typeof EXECUTION_HOST_LABEL_FIELDS)[number]>,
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

/** Replaces the host suffix, which names only one of a multi-checkout project's machines. */
export function SettingsCheckoutHostCounts({
  setups,
  className
}: {
  setups: readonly ProjectHostSetup[]
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const hostGroups = useMemo(() => groupSettingsCheckoutsByHost(setups), [setups])
  const labels = useAppStoreFields(
    EXECUTION_HOST_LABEL_FIELDS,
    useShallow((state) =>
      hostGroups.map((group) =>
        getSettingsCheckoutMachineKind(group[0]) === 'local'
          ? t('settings.projects.thisComputer', 'This computer')
          : selectSettingsCheckoutHostLabel(state, group[0], t)
      )
    )
  )
  const counts = useMemo(
    () => countSettingsCheckoutMachines(hostGroups, labels),
    [hostGroups, labels]
  )
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-2 text-3xs text-muted-foreground tabular-nums',
        className
      )}
    >
      {counts.map(({ kind, count, machines }) => {
        const Icon = MACHINE_KIND_ICONS[kind]
        const label = formatSettingsCheckoutMachineList({ count, machines }, t)
        return (
          <Tooltip key={kind}>
            <TooltipTrigger asChild>
              {/* Empty title keeps the row's native title from stacking on this tooltip. */}
              <span
                role="img"
                aria-label={label}
                title=""
                className="inline-flex items-center gap-0.5"
              >
                <Icon className="size-3" aria-hidden />
                {count}
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {label}
            </TooltipContent>
          </Tooltip>
        )
      })}
    </span>
  )
}
