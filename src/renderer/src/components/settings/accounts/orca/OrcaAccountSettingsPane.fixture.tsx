import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { OrcaProfileAuthStatus } from '#shared/orca-profiles/orca-profiles'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { stubBots } from '@/component-fixtures/fixture-bots'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { SettingsSection } from '../../section-layout/SettingsSection'
import { OrcaAccountOptionalBadge } from './OrcaAccountOptionalBadge'
import { OrcaAccountSettingsPane } from './OrcaAccountSettingsPane'

const SIGNED_OUT: OrcaProfileAuthStatus = {
  activeProfileId: 'local-default',
  configured: true,
  state: 'local',
  persistence: 'none'
}

const SIGNED_IN: OrcaProfileAuthStatus = {
  ...SIGNED_OUT,
  state: 'connected',
  persistence: 'encrypted',
  cloud: {
    cloudProfileId: 'cloud-1',
    userId: 'user-1',
    email: 'mara@northwind.dev',
    displayName: 'Mara Lin',
    linkedAt: 1
  }
}

const LINKS = [
  {
    source: 'slack',
    workspaceId: 'T1',
    workspaceName: 'Northwind',
    userId: 'U1',
    name: 'Mara Lin'
  },
  { source: 'github', workspaceId: 'github.com', workspaceName: '', userId: '1', name: 'mara-lin' },
  {
    source: 'linear',
    workspaceId: 'L1',
    workspaceName: 'Northwind',
    userId: 'P1',
    name: 'Mara Lin'
  }
].map((link) => ({ ...link, linkedAt: 1 }))

function pane(status: OrcaProfileAuthStatus, width = 720): ReturnType<typeof defineFixture> {
  return defineFixture({
    width,
    store: {
      orcaProfileAuthStatus: status,
      settings: { ...getDefaultSettings('/home/mara'), skillsPageAvailable: true }
    },
    setup: () => {
      Reflect.set(window.api, 'orcaProfiles', {
        authStatus: async () => status,
        avatarWriteSession: async () =>
          status.state === 'connected' && status.cloud
            ? {
                userId: status.cloud.userId,
                signInOrigin: status.signInOrigin,
                profileId: status.activeProfileId,
                generation: 1
              }
            : null
      })
      Reflect.set(window.api, 'sharedBotHosts', {
        list: async () => ({ sharing: true, hosts: [], requests: [] }),
        onChanged: () => () => {}
      })
      installSharedBotHostCatalog()
      stubBots([], undefined, {
        results: {
          'settings.get': { settings: { botsEnabled: true } },
          'bots.links.list': { ok: true, value: { links: LINKS } },
          'bots.discord.state': {
            ok: true,
            value: {
              allowed: false,
              canInstall: false,
              accounts: [],
              defaultBotId: null,
              guilds: []
            }
          }
        }
      })
    },
    render: () => (
      <div className="settings-view-shell">
        <SettingsSection
          id="orca-account"
          title="Orca Account"
          description="Share work instantly and reach your desktop from Orca Mobile wherever you are."
          badgeAccessory={<OrcaAccountOptionalBadge />}
          forceVisible
        >
          <OrcaAccountSettingsPane />
        </SettingsSection>
      </div>
    )
  })
}

export const signedIn = pane(SIGNED_IN)
export const signedInNarrow = pane(SIGNED_IN, 380)
export const signedOut = pane(SIGNED_OUT)
