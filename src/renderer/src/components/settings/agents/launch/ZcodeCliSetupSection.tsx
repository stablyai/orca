import { Suspense, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '../../../ui/button'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { getZcodeCliSetupSearchEntry } from './zcode-cli-setup-search'

const OnboardingInlineCommandTerminal = lazyWithRetry(
  () =>
    import('../../../onboarding/OnboardingInlineCommandTerminal').then((module) => ({
      default: module.OnboardingInlineCommandTerminal
    })),
  { reloadKey: 'zcode-cli-setup-inline-command-terminal' }
)

type SetupChoice = 'zai' | 'bigmodel' | 'api-key'

export function ZcodeCliSetupSection(): React.JSX.Element {
  const t = useTranslate()
  const commandOverride = useAppStoreKey(
    'settings',
    (settings) => settings?.agentCmdOverrides?.zcode
  )
  const [choice, setChoice] = useState<SetupChoice | null>(null)
  const executable = commandOverride?.trim() || 'zcode'
  const command = choice === 'api-key' ? executable : `${executable} login ${choice} --no-browser`

  const title = t('auto.components.settings.ZcodeCliSetupSection.title', 'Use GLM with ZCode')
  const description = t(
    'auto.components.settings.ZcodeCliSetupSection.description',
    'Sign in to use GLM as a coding agent. The quota API key above only monitors usage; ZCode owns its own sign-in and model selection.'
  )

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={getZcodeCliSetupSearchEntry().keywords}
      className="space-y-2"
    >
      <h4 className="text-xs font-medium">{title}</h4>
      <p className="text-xs text-muted-foreground">{description}</p>
      <p className="text-xs text-muted-foreground">
        {t(
          'auto.components.settings.ZcodeCliSetupSection.help',
          'Choose browser sign-in for your plan site, or use ZCode’s masked API-key setup. After signing in, start ZCode and use /model to choose a GLM model.'
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="xs"
          disabled={choice !== null}
          onClick={() => setChoice('zai')}
        >
          {t('auto.components.settings.ZcodeCliSetupSection.zai', 'Z.AI browser sign-in')}
        </Button>
        <Button
          variant="outline"
          size="xs"
          disabled={choice !== null}
          onClick={() => setChoice('bigmodel')}
        >
          {t('auto.components.settings.ZcodeCliSetupSection.bigmodel', 'BigModel browser sign-in')}
        </Button>
        <Button
          variant="outline"
          size="xs"
          disabled={choice !== null}
          onClick={() => setChoice('api-key')}
        >
          {t('auto.components.settings.ZcodeCliSetupSection.apiKey', 'ZCode API-key setup')}
        </Button>
        {choice ? (
          <Button variant="ghost" size="xs" onClick={() => setChoice(null)}>
            {t('auto.components.settings.ZcodeCliSetupSection.close', 'Close setup terminal')}
          </Button>
        ) : null}
      </div>
      {choice ? (
        <Suspense
          fallback={
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.ZcodeCliSetupSection.loading',
                'Loading sign-in terminal…'
              )}
            </p>
          }
        >
          <OnboardingInlineCommandTerminal
            command={command}
            title={t(
              'auto.components.settings.ZcodeCliSetupSection.terminalTitle',
              'ZCode sign-in'
            )}
            ariaLabel={t(
              'auto.components.settings.ZcodeCliSetupSection.terminalLabel',
              'ZCode sign-in terminal'
            )}
            description={
              choice === 'api-key'
                ? t(
                    'auto.components.settings.ZcodeCliSetupSection.apiKeyInstructions',
                    'Press Enter to start ZCode, then enter /login and choose the API-key option for your plan site. Enter the key in ZCode’s masked prompt.'
                  )
                : t(
                    'auto.components.settings.ZcodeCliSetupSection.oauthInstructions',
                    'Press Enter to run the sign-in command, then open the authorization URL printed by ZCode. Sign-in is saved on this terminal’s execution host.'
                  )
            }
            autoScrollIntoView={false}
            terminalTopMarginPx={8}
            worktreeId="zcode-sign-in-terminal"
          />
        </Suspense>
      ) : null}
    </SearchableSetting>
  )
}
