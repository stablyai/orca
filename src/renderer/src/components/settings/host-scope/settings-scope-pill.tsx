// One label for where a Settings item lives, the same on every resource page: this computer (or the
// host Settings picked), the project, or Orca Cloud (the team's or only yours). It looks like upstream's
// SettingScopeLabel so the two read as one system.
import { useTranslate } from '@/i18n/use-translate'
import { useOrcaCloudApiAvailable } from '@/hooks/useOrcaCloudApiAvailability'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type SettingsItemScope =
  /** `hostName` null: this computer. */
  | { kind: 'host'; hostName: string | null }
  | { kind: 'project' }
  | { kind: 'cloud'; owner: 'org' | 'you' }

export function useSettingsScopeLabel(): (scope: SettingsItemScope) => string {
  const t = useTranslate()
  return (scope) => {
    switch (scope.kind) {
      case 'host':
        return scope.hostName ?? t('components.settings.hostScope.thisComputer', 'This computer')
      case 'project':
        return t('settings.scope.project', 'Project')
      case 'cloud':
        return scope.owner === 'org'
          ? t('settings.scope.cloudTeam', 'Orca Cloud · Team')
          : t('settings.scope.cloudYou', 'Orca Cloud · You')
    }
  }
}

export function SettingsScopePill({ scope }: { scope: SettingsItemScope }): React.JSX.Element {
  const label = useSettingsScopeLabel()(scope)
  return (
    <span
      data-settings-item-scope={scope.kind === 'cloud' ? `cloud-${scope.owner}` : scope.kind}
      className="inline-flex shrink-0 items-center rounded-full border border-border/40 bg-muted/30 px-1.5 py-0.5 text-3xs font-medium leading-none whitespace-nowrap text-muted-foreground"
    >
      {label}
    </span>
  )
}

/** A group title followed by the scope its items share. */
export function ScopedTitle({
  title,
  scope
}: {
  title: React.ReactNode
  scope: SettingsItemScope | null
}): React.JSX.Element {
  return (
    <span className="inline-flex items-center gap-2">
      {title}
      {scope ? <SettingsScopePill scope={scope} /> : null}
    </span>
  )
}

/**
 * Titles for a host's groups on a page Orca Cloud items share: they say which host they belong to.
 * Builds without Orca Cloud keep upstream's plain titles.
 */
export function useHostScopedTitle(
  target: RuntimeClientTarget,
  hostName: string
): (title: string) => React.ReactNode {
  const cloudOnPage = useOrcaCloudApiAvailable()
  const scope: SettingsItemScope | null = cloudOnPage
    ? { kind: 'host', hostName: target.kind === 'local' ? null : hostName }
    : null
  return (title) => (scope ? <ScopedTitle title={title} scope={scope} /> : title)
}
