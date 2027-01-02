// @protected-copy: drawn inside the security-surface setup dialog
import { useTranslate } from '@/i18n/use-translate'
import { larkAppOfKey, type ConnectorLarkAppStatus } from '#shared/connector-bot-lark-contract'

/** A company's own server can take the keys and still offer no live connection. */
export function LarkFinishLine(p: { app: ConnectorLarkAppStatus }): string {
  const t = useTranslate()
  const address = larkAppOfKey(p.app.appId).serverAddress
  return address && p.app.wsState !== 'connected'
    ? t(
        'bots.lark.manualFinish.socketWaitingLine',
        'Keys accepted · waiting for the live connection to {{address}}',
        { address }
      )
    : t('bots.lark.manualFinish.connectedLine', 'Connected · persistent connection is live')
}
