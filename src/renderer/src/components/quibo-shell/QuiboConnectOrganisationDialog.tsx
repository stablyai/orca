import type React from 'react'
import { SettingRow } from '@/components/plugins/page/PluginSettingsSection'
import type { PluginDeclaredSettingsState } from '@/components/plugins/state/use-plugin-declared-settings'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'

/** The Factory plugin's own organisation settings, without the rest of its settings page. */
export function QuiboConnectOrganisationDialog({
  settingKeys,
  factorySettings,
  onClose,
  onCloseAutoFocus
}: {
  settingKeys: readonly string[]
  factorySettings: PluginDeclaredSettingsState
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { snapshot, errors, write } = factorySettings
  const settings = (snapshot?.settings ?? []).filter((entry) => settingKeys.includes(entry.key))
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent scrollable onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>
            {t('quibo.shell.connectOrganisation.title', 'Connect an organisation')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'quibo.shell.connectOrganisation.description',
              'Each field is saved on this computer when you leave it. The token stays in its own file.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="overflow-hidden rounded-xl border border-border">
          {settings.map((setting) => (
            <SettingRow
              key={setting.key}
              setting={setting}
              value={snapshot?.values[setting.key]}
              error={errors[setting.key]}
              onWrite={(value) => write(setting.key, value)}
            />
          ))}
        </div>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            {t('quibo.shell.connectOrganisation.done', 'Done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
