import type { ReactNode } from 'react'
import { useRouteHandoff } from '../navigation/route-handoff'
import { DefaultAgentViewCard } from './default-agent-view-card'
import { MobileSettingsSection, type MobileSettingsMenuItem } from './mobile-settings-menu'
import { mobileSettingsMenuGroups } from './mobile-settings-menu-items'
import { SettingsScreen, SettingsSection } from './settings-screen-frame'
import { appearanceOptions } from './appearance-settings-screen'
import { useMobileAppearancePreference } from '../theme/mobile-appearance'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { tailscaleLabel, type TailscaleState } from '../tailscale/tailscale-state'

export default function SettingsMenuScreen({
  push,
  onBack,
  openExternal,
  aboutValue,
  accountItem,
  tailscaleState,
  children
}: {
  push: (route: string) => void
  onBack?: () => void
  openExternal: (url: string) => Promise<unknown>
  /** About's row value: the installed version, or that an update is out. */
  aboutValue?: string
  /** Alone above the other groups, where the phone has an Orca account to show. */
  accountItem?: MobileSettingsMenuItem
  tailscaleState?: TailscaleState
  /** Notices that need the user, between the surfaces and help. */
  children?: ReactNode
}) {
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const preference = useMobileAppearancePreference()
  const [hosts, looks, surfaces, help] = mobileSettingsMenuGroups({
    push,
    tailscaleValue: tailscaleState === undefined ? undefined : tailscaleLabel(tailscaleState, t),
    openExternal: (url) => void openExternal(url),
    appearanceValue: appearanceOptions(t).find((option) => option.value === preference)?.label,
    aboutValue,
    t
  })
  return (
    <SettingsScreen
      title={t('common.settings', 'Settings')}
      onBack={onBack ?? (() => router.back())}
    >
      {accountItem ? <MobileSettingsSection first items={[accountItem]} /> : null}
      <MobileSettingsSection first={!accountItem} items={hosts} />
      <MobileSettingsSection items={looks} />
      <SettingsSection>
        <DefaultAgentViewCard />
      </SettingsSection>
      <MobileSettingsSection items={surfaces} />
      {children}
      <MobileSettingsSection items={help} />
    </SettingsScreen>
  )
}
