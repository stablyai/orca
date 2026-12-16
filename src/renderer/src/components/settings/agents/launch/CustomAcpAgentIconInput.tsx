import { toast } from 'sonner'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { customAcpAgentIconSrc } from '../../../../../../shared/agent-launch/catalog/custom-acp-agent-icon'
import { Button } from '../../../ui/button'
import { CustomAcpAgentIcon } from '@/components/agent/icons/CustomAcpAgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { CustomAcpAgentNameInput } from './CustomAcpAgentNameInput'

type Props = {
  settings: Pick<GlobalSettings, 'customAcpAgentIcon'>
}

/** The Custom ACP agent's icon: an image file the user picks, or the generic glyph. */
export function CustomAcpAgentIconInput({ settings }: Props): React.JSX.Element | null {
  const t = useTranslate()
  const pick = window.api.shell.pickAgentIconImage
  if (!pick) {
    return null
  }
  const save = (icon: string | undefined): void => {
    void useAppStore
      .getState()
      .updateSettingsOrThrow({ customAcpAgentIcon: icon })
      .catch((error: unknown) => {
        toast.error(t('settings.agents.customAcpIconFailed', "Couldn't save the icon"), {
          description: error instanceof Error ? error.message : String(error)
        })
      })
  }
  const choose = async (): Promise<void> => {
    try {
      const result = await pick()
      if (!result) {
        return
      }
      if ('error' in result) {
        toast.error(
          result.errorCode === 'tooLarge'
            ? t(
                'settings.agents.customAcpIconErrors.tooLarge',
                'Agent icon image must be 256KB or smaller.'
              )
            : t(
                'settings.agents.customAcpIconErrors.unsupported',
                'Agent icons must be PNG, JPEG, SVG or WebP files.'
              )
        )
        return
      }
      save(result.dataUrl)
    } catch (error) {
      toast.error(t('settings.agents.customAcpIconFailed', "Couldn't save the icon"), {
        description: error instanceof Error ? error.message : String(error)
      })
    }
  }
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">
        {t('settings.agents.customAcpIcon', 'Icon')}
      </span>
      <div className="flex items-center gap-2">
        <CustomAcpAgentIcon size={20} />
        <Button type="button" variant="outline" size="xs" onClick={() => void choose()}>
          {t('settings.agents.customAcpIconChoose', 'Choose image…')}
        </Button>
        {customAcpAgentIconSrc(settings) && (
          <Button type="button" variant="ghost" size="xs" onClick={() => save(undefined)}>
            {t('settings.agents.customAcpIconRemove', 'Remove')}
          </Button>
        )}
      </div>
    </div>
  )
}

/** The Custom ACP agent's own name and icon, shown first in its settings row. */
export function CustomAcpAgentIdentityInputs({
  settings
}: {
  settings: Pick<
    GlobalSettings,
    'customAcpAgentName' | 'customAcpAgentReportedName' | 'customAcpAgentIcon'
  >
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-2">
      <CustomAcpAgentNameInput settings={settings} />
      <CustomAcpAgentIconInput settings={settings} />
    </div>
  )
}
