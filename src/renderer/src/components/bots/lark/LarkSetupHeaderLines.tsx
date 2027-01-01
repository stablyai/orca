// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  larkAppOfKey,
  type ConnectorLarkAppStatus,
  type LarkRegion
} from '#shared/connector-bot-lark-contract'

/** Under the manual setup's title: which of the two it is for, and the way to the other. */
export function LarkRegionLine(p: {
  region: LarkRegion
  busy: boolean
  onPick: (region: LarkRegion) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [other, name, otherName] =
    p.region === 'feishu'
      ? ([
          'lark',
          t('bots.lark.region.feishu', 'Feishu (中国大陆)'),
          t('bots.lark.service.lark', 'Lark')
        ] as const)
      : ([
          'feishu',
          t('bots.lark.region.lark', 'Lark'),
          t('bots.lark.service.feishu', 'Feishu')
        ] as const)
  return (
    <p className="text-sm text-muted-foreground">
      {name}
      {' · '}
      <Button variant="link" size="inlineText" disabled={p.busy} onClick={() => p.onPick(other)}>
        {t('bots.lark.steps.otherRegion', 'Use {{other}} instead', { other: otherName })}
      </Button>
    </p>
  )
}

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
