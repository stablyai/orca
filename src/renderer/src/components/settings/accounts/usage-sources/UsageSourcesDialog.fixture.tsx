import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { UsageSourcesSetting } from './UsageSourcesDialog'

const SEEDED_CLAUDE_ACCOUNTS = [
  {
    id: 'cl-work',
    email: 'work@example.test',
    displayName: 'Work',
    managedAuthPath: '/fixture/.claude-work',
    authMethod: 'subscription-oauth' as const,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  },
  {
    id: 'cl-personal',
    email: 'personal@example.test',
    displayName: 'Personal',
    managedAuthPath: '/fixture/.claude-personal',
    authMethod: 'subscription-oauth' as const,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
]

const SEEDED_CODEX_ACCOUNTS = [
  {
    id: 'cx-plus',
    email: 'plus@example.test',
    displayName: 'Codex Plus',
    managedHomePath: '/fixture/.codex-plus',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
]

function UsageSourcesFixture(): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  if (!settings) {
    return null
  }
  return (
    <div className="settings-view-shell bg-background p-8 text-foreground">
      <UsageSourcesSetting
        model={{
          isRemoteAccountScope: false,
          settings,
          updateSettings: appStoreActions.updateSettings,
          visibleClaudeAccounts: SEEDED_CLAUDE_ACCOUNTS,
          visibleCodexAccounts: SEEDED_CODEX_ACCOUNTS
        }}
      />
    </div>
  )
}

export const rowNative = defineFixture({
  width: 720,
  render: () => <UsageSourcesFixture />
})

export const dialogExternal = defineFixture({
  width: 820,
  store: {
    settings: {
      ...getDefaultSettings('/fixture'),
      externalUsageSources: {
        claude: {
          mode: 'external',
          external: {
            command: 'my-usage-tool',
            args: ['usage', '--json'],
            format: 'orca-v1',
            cacheTtlSeconds: 45
          },
          accounts: {
            'cl-work': {
              mode: 'external',
              external: { command: '', accountSelector: 'work' }
            },
            'cl-personal': { mode: 'native' }
          }
        },
        codex: { mode: 'native' }
      }
    }
  },
  render: () => <UsageSourcesFixture />,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button')?.click()
  }
})
