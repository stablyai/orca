import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { WorkspaceSshGate } from '../workspace-ssh-gate'
import { workspaceSshStatusLabel } from '../workspace-ssh-gate'
import { Button } from '../../../ui/components/Button'
import { ListRow } from '../../../ui/components/ListRow'
import { SheetField } from '../../../ui/components/sheet-form'
import { Text } from '../../../ui/components/Text'
import { cn, View } from '../../../ui/primitives'

export function NewWorkspaceSshConnectionField({
  repoName,
  sshGate,
  onConnect
}: {
  repoName: string
  sshGate: WorkspaceSshGate
  onConnect: () => void
}) {
  const t = useMobileTranslation()
  const connected = sshGate.status === 'connected'
  return (
    <SheetField label={t('components.newWorkspaceSshConnectionField.label', 'SSH Connection')}>
      <View className="overflow-hidden rounded-lg bg-card">
        <ListRow
          title={repoName}
          subtitle={workspaceSshStatusLabel(sshGate.status, t)}
          leading={{
            kind: 'custom',
            width: 24,
            node: (
              <View className="size-6 items-center justify-center">
                <View
                  className={cn(
                    'size-2 rounded-full',
                    connected
                      ? 'bg-success'
                      : sshGate.connectInProgress
                        ? 'bg-warning'
                        : 'bg-danger'
                  )}
                />
              </View>
            )
          }}
          trailing={
            connected ? null : (
              <Button
                size="sm"
                variant="secondary"
                label={t('components.newWorkspaceSshConnectionField.connect', 'Connect')}
                loading={sshGate.connectInProgress}
                loadingLabel={t(
                  'components.newWorkspaceSshConnectionField.connecting',
                  'Connecting...'
                )}
                onPress={onConnect}
              />
            )
          }
        />
        {sshGate.error || sshGate.needsDesktopServerRecovery ? (
          <View className="gap-1 px-4 pb-3">
            {sshGate.error ? (
              <Text variant="footnote" tone="danger">
                {sshGate.error}
              </Text>
            ) : null}
            {sshGate.needsDesktopServerRecovery ? (
              <Text variant="footnote" tone="muted">
                {t(
                  'components.newWorkspaceSshConnectionField.serverRecovery',
                  'Its server needs recovering from the desktop: Settings → SSH hosts → Recover server.'
                )}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
    </SheetField>
  )
}
