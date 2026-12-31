import { useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { Button } from '../../ui/button'
import { Collapse } from '@/components/ui/collapse'
import { MobileEmulatorAgentSetupGuideSteps } from './MobileEmulatorAgentSetupGuideSteps'
import type { useMobileEmulatorAgentSetupState } from './use-mobile-emulator-agent-setup-state'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

type MobileEmulatorAgentSetupGuideProps = {
  setup: ReturnType<typeof useMobileEmulatorAgentSetupState>
}

export function MobileEmulatorAgentSetupGuide({
  setup
}: MobileEmulatorAgentSetupGuideProps): React.JSX.Element {
  const t = useTranslate()
  const dismissMobileEmulatorAgentSetup = appStoreActions.dismissMobileEmulatorAgentSetup
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const recordFeatureInteraction = appStoreActions.recordFeatureInteraction
  const [expanded, setExpanded] = useState(false)

  const dismiss = (): void => {
    dismissMobileEmulatorAgentSetup()
  }

  const openSettings = (): void => {
    recordFeatureInteraction('mobile-emulator-agent-setup')
    openSettingsTarget({ pane: 'mobile-emulator', repoId: null })
    openSettingsPage()
  }

  return (
    <div
      role="region"
      aria-label={t(
        'auto.components.emulator.pane.MobileEmulatorAgentSetupGuide.2fda9ff015',
        'Set up agent control'
      )}
      className="overflow-hidden rounded-lg border border-border bg-card text-card-foreground shadow-[0_10px_24px_rgba(0,0,0,0.18)]"
    >
      <div className="flex items-center gap-2 px-3 py-2">
        <p role="status" className="min-w-0 flex-1 text-[11px] leading-4 text-muted-foreground">
          {setup.setupComplete ? (
            <span className="font-medium text-foreground">
              {t(
                'auto.components.emulator.pane.MobileEmulatorAgentSetupGuide.0ac0fef514',
                'Agent control is ready.'
              )}
            </span>
          ) : (
            <>
              <span className="font-medium text-foreground">
                {t(
                  'auto.components.emulator.pane.MobileEmulatorAgentSetupGuide.2bdfff8763',
                  'Agent control (optional).'
                )}{' '}
              </span>
              {t(
                'auto.components.emulator.pane.MobileEmulatorAgentSetupGuide.installSkillPrompt',
                'Install the Orca CLI skill when you want agents to drive this simulator.'
              )}
            </>
          )}
        </p>

        <div className="flex shrink-0 items-center gap-1 self-center">
          {setup.setupComplete ? (
            <Button
              type="button"
              size="sm"
              variant="default"
              className="h-6 px-2.5 text-[11px]"
              onClick={dismiss}
            >
              {t('auto.components.emulator.pane.MobileEmulatorAgentSetupGuide.d10ae98046', 'Done')}
            </Button>
          ) : (
            <>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[11px] text-muted-foreground"
                onClick={dismiss}
              >
                {t(
                  'auto.components.emulator.pane.MobileEmulatorAgentSetupGuide.3756cbeca7',
                  'Not now'
                )}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={expanded ? 'secondary' : 'default'}
                className="h-6 gap-1 px-2 text-[11px]"
                aria-expanded={expanded}
                onClick={() => setExpanded((value) => !value)}
              >
                <span className="inline-grid text-center">
                  <span className="col-start-1 row-start-1">
                    {expanded
                      ? t(
                          'auto.components.emulator.pane.MobileEmulatorAgentSetupGuide.6d950431d2',
                          'Hide'
                        )
                      : t(
                          'auto.components.emulator.pane.MobileEmulatorAgentSetupGuide.ebceac65a4',
                          'Set up'
                        )}
                  </span>
                  <span
                    aria-hidden="true"
                    className="invisible col-start-1 row-start-1 select-none"
                  >
                    {expanded
                      ? t(
                          'auto.components.emulator.pane.MobileEmulatorAgentSetupGuide.ebceac65a4',
                          'Set up'
                        )
                      : t(
                          'auto.components.emulator.pane.MobileEmulatorAgentSetupGuide.6d950431d2',
                          'Hide'
                        )}
                  </span>
                </span>
                {expanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
              </Button>
            </>
          )}
        </div>
      </div>

      <Collapse open={expanded && !setup.setupComplete}>
        <div className="scrollbar-sleek max-h-[min(36vh,16rem)] overflow-y-auto border-t border-border/60 px-3 pb-2">
          <MobileEmulatorAgentSetupGuideSteps setup={setup} />
          <div className="pb-1 pt-1">
            <button
              type="button"
              onClick={openSettings}
              className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              {t(
                'auto.components.emulator.pane.MobileEmulatorAgentSetupGuide.3f003507f4',
                'Open setup'
              )}
            </button>
          </div>
        </div>
      </Collapse>
    </div>
  )
}
