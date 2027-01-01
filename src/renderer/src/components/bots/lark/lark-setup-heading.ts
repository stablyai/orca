// @protected-copy: drawn inside the security-surface setup dialog
import type { Translate } from '@/i18n/use-translate'
import type { ConnectorLarkAppStatus } from '#shared/connector-bot-lark-contract'
import type { LarkSetupStep } from './lark-setup-step'

export function larkSetupTitle(
  t: Translate,
  kind: LarkSetupStep['kind'],
  sv: { name: string; service: string },
  updatingCredentials: boolean
): string {
  switch (kind) {
    case 'connected':
    case 'pending-admin':
      return t('bots.lark.setup.isIn', '{{name}} is in {{service}}', sv)
    case 'pending-enable':
      return t('bots.lark.setup.pendingTitle', 'Waiting for admin approval')
    case 'manual-finish':
      return t('bots.lark.manualFinish.title', 'Finish in {{service}}', sv)
    case 'region':
    case 'qr':
    case 'manual':
      return updatingCredentials
        ? t('bots.lark.setup.updateCredentialsTitle', 'Update {{service}} credentials', sv)
        : t('components.native-chat.connectorOffer.connectService', 'Connect {{service}}', {
            service:
              kind === 'region' ? t('bots.lark.service.combined', 'Feishu / Lark') : sv.service
          })
  }
}

/** Who the app was connected as, with their organization when both are known. */
export function larkSignedInAs(t: Translate, app: ConnectorLarkAppStatus | null): string | null {
  return app?.ownerName && app.tenantName
    ? t('bots.lark.setup.signedInInOrg', '{{owner}} in {{org}}', {
        owner: app.ownerName,
        org: app.tenantName
      })
    : (app?.ownerName ?? app?.tenantName ?? null)
}
