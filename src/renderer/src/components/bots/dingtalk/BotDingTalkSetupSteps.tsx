// @protected-copy: drawn inside the security-surface setup dialog
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import {
  DINGTALK_CLIENT_AUTH_FAILED,
  type DingTalkConnectorState,
  type DingTalkCredentials,
  type DingTalkRegistration
} from '../../../../../shared/connector-bot-dingtalk-contract'
import { ConnectorQrStep } from '../connectors/ConnectorQrStep'
import { CopyFieldRow } from '../connectors/CopyFieldRow'

const CONSOLE = 'https://open-dev.dingtalk.com/'
const PERMISSION_SCOPES = 'qyapi_robot_sendmsg\nCard.Instance.Write\nCard.Streaming.Write'

export type DingTalkSetupStep =
  | { kind: 'qr'; registration?: DingTalkRegistration; ready?: boolean }
  | { kind: 'manual' }
  | { kind: 'pair'; app?: DingTalkConnectorState }

export function DingTalkSetupStepView(p: {
  step: DingTalkSetupStep
  clientId?: string
  busy?: boolean
  error?: string
  close: () => void
  showQr: () => void
  useManual: () => void
  finishQr: (id: string) => void
  connect: (credentials: DingTalkCredentials) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { step } = p
  const registration = step.kind === 'qr' ? step.registration : undefined
  return (
    <>
      {p.error ? (
        <p className="text-sm text-destructive" role="alert">
          {p.error === DINGTALK_CLIENT_AUTH_FAILED
            ? t(
                'bots.dingtalk.badCredentials',
                'DingTalk rejected these credentials. Check the Client ID and Client Secret.'
              )
            : t('bots.dingtalk.setupError', 'Could not connect to DingTalk.')}
        </p>
      ) : null}
      {step.kind === 'manual' ? (
        <DingTalkManualForm
          clientId={p.clientId}
          busy={p.busy}
          close={p.close}
          connect={p.connect}
        />
      ) : step.kind === 'pair' ? (
        <>
          {!step.app ? (
            <p className="text-sm">{t('bots.dingtalk.waiting', 'Waiting for DingTalk')}</p>
          ) : step.app.ownerStaffId ? (
            <p className="text-sm">
              {step.app.robotName && <strong>{step.app.robotName} </strong>}
              {t('bots.dingtalk.paired', 'Connected. Owner paired.')}
            </p>
          ) : (
            <DingTalkPairCode code={step.app.pairingCode} />
          )}
          <DialogFooter>
            <Button onClick={p.close}>{t('bots.dingtalk.done', 'Done')}</Button>
          </DialogFooter>
        </>
      ) : registration ? (
        <ConnectorQrStep
          qrValue={registration.verificationUrl}
          qrLabel={t('bots.dingtalk.qrLabel', 'DingTalk setup QR code')}
          lead={t(
            'bots.dingtalk.scan',
            'Scan with DingTalk and confirm creation of an internal robot application.'
          )}
          inactive={step.ready}
          status={
            step.ready ? (
              <Button size="sm" disabled={p.busy} onClick={() => p.finishQr(registration.id)}>
                {t('bots.dingtalk.finishQr', 'Connect this robot')}
              </Button>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t('bots.dingtalk.waiting', 'Waiting for DingTalk')}
              </p>
            )
          }
          alternative={{
            label: t('bots.dingtalk.manual', 'Set up manually'),
            onClick: p.useManual
          }}
          activeLink={step.ready ? '' : registration.verificationUrl}
          openLabel={t('bots.dingtalk.open', 'Open in browser')}
          onOpenLink={(url) => void openAppHttpLink(url)}
          copyLabel={t('bots.dingtalk.copyLink', 'Copy setup link')}
          closeLabel={t('common.cancel', 'Cancel')}
          onClose={p.close}
        />
      ) : (
        <DialogFooter>
          <Button variant="ghost" disabled={p.busy} onClick={p.useManual}>
            {t('bots.dingtalk.manual', 'Set up manually')}
          </Button>
          <Button disabled={p.busy} onClick={p.showQr}>
            {t('bots.dingtalk.showQr', 'Show QR code')}
          </Button>
        </DialogFooter>
      )}
    </>
  )
}

export function DingTalkPairCode({ code }: { code?: string }): React.JSX.Element {
  const t = useTranslate()
  const command = `pair ${code}`
  return code ? (
    <div className="space-y-2">
      <p className="text-sm">
        {t(
          'bots.dingtalk.pairDm',
          'Send this command in a direct message to your robot within 10 minutes.'
        )}
      </p>
      <CopyFieldRow text={command} label={t('bots.dingtalk.copyPair', 'Copy pairing command')} />
    </div>
  ) : (
    <p className="text-sm text-muted-foreground">
      {t('bots.dingtalk.pairWait', 'Pairing is unavailable. Check again shortly.')}
    </p>
  )
}

function DingTalkManualForm(p: {
  clientId?: string
  busy?: boolean
  close: () => void
  connect: (credentials: DingTalkCredentials) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault()
        const fields = new FormData(event.currentTarget)
        p.connect({
          clientId: String(fields.get('clientId') ?? '').trim(),
          clientSecret: String(fields.get('clientSecret') ?? '').trim()
        })
      }}
    >
      <p className="text-sm text-muted-foreground">
        {t(
          'bots.dingtalk.manualSteps',
          'Add a robot to an internal app, select Stream mode and grant the scopes below. In Version Management and Release, you must publish a version and verify its visibility. Unpublished robots can connect but cannot send messages.'
        )}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => void openAppHttpLink(CONSOLE)}
      >
        {t('bots.dingtalk.console', 'Open DingTalk Developer Console')}
      </Button>
      <CopyFieldRow
        wrap
        text={PERMISSION_SCOPES}
        label={t('bots.dingtalk.copyScopes', 'Copy permission scopes')}
      />
      <div className="space-y-1.5">
        <Label htmlFor="dingtalk-client-id">
          {t('bots.dingtalk.clientId', 'Client ID (AppKey)')}
        </Label>
        <Input
          id="dingtalk-client-id"
          autoComplete="off"
          name="clientId"
          defaultValue={p.clientId}
          readOnly={Boolean(p.clientId)}
          required
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="dingtalk-secret">
          {t('bots.dingtalk.secret', 'Client Secret (AppSecret)')}
        </Label>
        <Input
          id="dingtalk-secret"
          autoComplete="new-password"
          type="password"
          name="clientSecret"
          required
        />
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={p.close}>
          {t('common.cancel', 'Cancel')}
        </Button>
        <Button type="submit" disabled={p.busy}>
          {t('bots.dingtalk.connect', 'Connect')}
        </Button>
      </DialogFooter>
    </form>
  )
}
