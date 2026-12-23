import type React from 'react'
import { LogOut } from 'lucide-react'
import { SettingsRow } from '@/components/settings/form-controls/SettingsFormControls'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { signOutCopy } from './quibo-sign-out-copy'
import type { QuiboSignOut } from './use-quibo-sign-out'

export function QuiboOrgSignOut({
  signOut: { status, ask }
}: {
  signOut: QuiboSignOut
}): React.JSX.Element {
  const t = useTranslate()
  const description =
    status.kind === 'ready'
      ? t(
          'quibo.shell.orgPages.signOutHint',
          'It is saved on {{computer}}. Signing out removes it from that computer only.',
          { computer: status.computer }
        )
      : status.kind === 'elsewhere'
        ? t(
            'quibo.shell.orgPages.signOutElsewhere',
            'It is saved on {{computers}}, not on this computer. Sign out in Quibo there.',
            { computers: status.computers.join(', ') }
          )
        : t(
            'quibo.shell.orgPages.signOutUnreadable',
            'Quibo did not find it in the organisations saved on this computer, or could not read that list, so it cannot sign out here.'
          )
  return (
    <SettingsGroup>
      <SettingsRow
        label={t('quibo.shell.orgPages.connection', 'Connection')}
        description={description}
        control={
          status.kind === 'ready' ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="quibo-sign-out"
              onClick={ask}
            >
              <LogOut />
              {signOutCopy('action')}
            </Button>
          ) : null
        }
      />
    </SettingsGroup>
  )
}
