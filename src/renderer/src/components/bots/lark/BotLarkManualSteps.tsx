// @protected-copy: drawn inside the security-surface setup dialog
import React, { useId, useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useFieldError, useSubmitAttempt } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { botMcpAppHost } from '#shared/bots/connectors/bot-mcp-apps'
import { HOW_TO_ASK_ESCAPED } from '../connectors/BotHowToAsk'
import { LarkStepRow, LarkSteps } from './LarkSetupStepRows'
import { LarkServerAddressField, useLarkAddressError } from './LarkServerAddressField'
import { LarkErrorAlert, type LarkStepCommon } from './BotLarkSetupSteps'
import {
  isLarkAppAlreadyLinkedError,
  larkDeveloperConsoleUrl,
  larkManualPermissionsJson,
  type LarkSetupStep
} from './lark-setup-step'

/** What was typed, held by the dialog: leaving the page for the QR code keeps it. */
export type LarkManualDraft = {
  appId: string
  appSecret: string
  address: string
  advancedOpen: boolean
}
export const EMPTY_LARK_MANUAL_DRAFT: LarkManualDraft = {
  appId: '',
  appSecret: '',
  address: '',
  advancedOpen: false
}

type ManualProps = LarkStepCommon & {
  step: Extract<LarkSetupStep, { kind: 'manual' }>
  draft: LarkManualDraft
  onDraft: (patch: Partial<LarkManualDraft>) => void
  takesServerAddress: boolean
  /** The console took this window's place: the dialog makes room for it. */
  onConsoleInOrca: () => void
  onConnect: (appId: string, appSecret: string, serverAddress?: string) => void
  onClearError: () => void
  canScan: boolean
  onUseQr: () => void
}

function useLarkKeys(p: ManualProps) {
  const [attempted, setAttempted] = useSubmitAttempt()
  const [addressInvalid, setAddressInvalid] = useState(false)
  const serverAddress = botMcpAppHost(p.draft.address) || undefined
  const submit = (event: React.FormEvent): void => {
    event.preventDefault()
    setAttempted(true)
    const host = botMcpAppHost(p.draft.address)
    const bad = host === null || (host !== '' && !p.takesServerAddress)
    setAddressInvalid(bad)
    if (p.draft.address.trim()) {
      p.onDraft({ advancedOpen: true })
    }
    const [id, secret] = [p.draft.appId.trim(), p.draft.appSecret.trim()]
    if (!p.busy && !bad && id && secret) {
      p.onConnect(id, secret, serverAddress)
    }
  }
  const edit = (patch: Partial<LarkManualDraft>): void => {
    p.onDraft(patch)
    setAddressInvalid(false)
    if (p.step.error) {
      p.onClearError()
    }
  }
  return { attempted, addressInvalid, serverAddress, submit, edit }
}

function LarkKeyFields(p: ManualProps & { keys: ReturnType<typeof useLarkKeys> }) {
  const t = useTranslate()
  const errorId = useId()
  const { keys, draft } = p
  const idError = useFieldError(keys.attempted && !draft.appId.trim())
  const secretError = useFieldError(keys.attempted && !draft.appSecret.trim())
  const addressError = useLarkAddressError(keys.serverAddress, { ...p, error: p.step.error })
  const linked = isLarkAppAlreadyLinkedError(p.step.error)
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2.5">
        <div className="space-y-1.5">
          <Label htmlFor="lark-app-id">{t('bots.lark.manual.appId', 'App ID')}</Label>
          <Input
            id="lark-app-id"
            value={draft.appId}
            aria-invalid={linked || undefined}
            aria-describedby={linked ? errorId : undefined}
            {...idError.props}
            onChange={(e) => keys.edit({ appId: e.target.value })}
            placeholder={t('bots.lark.manual.appIdPlaceholder', 'cli_…')}
            autoComplete="off"
            spellCheck={false}
          />
          {idError.hint}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="lark-app-secret">{t('bots.lark.manual.appSecret', 'App Secret')}</Label>
          <Input
            id="lark-app-secret"
            type="password"
            {...secretError.props}
            value={draft.appSecret}
            onChange={(e) => keys.edit({ appSecret: e.target.value })}
            autoComplete="off"
          />
          {secretError.hint}
        </div>
      </div>
      <LarkServerAddressField
        service={p.service}
        region={p.step.region}
        hostLabel={p.hostLabel}
        supported={p.takesServerAddress}
        invalid={keys.addressInvalid}
        error={p.step.error}
        value={draft.address}
        onValue={(address) => keys.edit({ address })}
        expanded={draft.advancedOpen || addressError !== null}
        onExpanded={(advancedOpen) => p.onDraft({ advancedOpen })}
      />
      <LarkErrorAlert
        id={errorId}
        error={addressError ? null : p.step.error}
        service={p.service}
        hostLabel={p.hostLabel}
        manual
      />
    </div>
  )
}

function OpenConsoleButton(p: {
  label: string
  url: string
  onConsoleInOrca: () => void
}): React.JSX.Element {
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      onClick={() => {
        if (openAppHttpLink(p.url) === 'orca-browser') {
          p.onConsoleInOrca()
        }
      }}
    >
      {p.label}
      <ExternalLink />
    </Button>
  )
}

export function LarkManualSteps(p: ManualProps): React.JSX.Element {
  const t = useTranslate()
  const keys = useLarkKeys(p)
  return (
    <form className="space-y-4" onSubmit={keys.submit}>
      <LarkSteps>
        <LarkStepRow
          n={1}
          title={t('bots.lark.steps.createTitle', 'Create the app')}
          action={
            <OpenConsoleButton
              label={t('bots.lark.steps.openConsole', 'Open console')}
              url={larkDeveloperConsoleUrl(p.step.region, keys.serverAddress)}
              onConsoleInOrca={p.onConsoleInOrca}
            />
          }
          text={t(
            'bots.lark.steps.create',
            'Choose <strong>Create Custom App</strong>, then add <strong>Bot</strong> under <strong>Add Features</strong>.'
          )}
        />
        <LarkStepRow
          n={2}
          title={t('bots.lark.steps.permissionsTitle', 'Add the permissions')}
          action={
            <CopyTextButton
              showLabel
              variant="outline"
              text={larkManualPermissionsJson()}
              label={t('bots.lark.steps.copyPermissions', 'Copy permissions')}
            />
          }
          text={t(
            'bots.lark.steps.permissions',
            'In <strong>Permissions & Scopes</strong>, paste into <strong>Batch import/export scopes</strong>.'
          )}
        />
        <LarkStepRow
          n={3}
          title={t('bots.lark.steps.keysTitle', 'Paste the keys')}
          text={t(
            'bots.lark.steps.keys',
            'From <strong>Credentials & Basic Info</strong>. They stay on {{host}}.',
            { host: p.hostLabel, ...HOW_TO_ASK_ESCAPED }
          )}
        >
          <LarkKeyFields {...p} keys={keys} />
        </LarkStepRow>
      </LarkSteps>
      <DialogFooter className="items-center">
        <Button
          type="button"
          variant="link-muted"
          size="inlineText"
          className="mr-auto"
          disabled={p.busy}
          onClick={p.onUseQr}
        >
          {p.canScan
            ? t('bots.lark.setup.useQrInstead', 'Use QR code instead')
            : t('bots.lark.manual.back', 'Back')}
        </Button>
        <Button type="button" variant="ghost" onClick={p.onClose}>
          {t('bots.discord.setup.close', 'Close')}
        </Button>
        <Button type="submit" disabled={p.busy}>
          {p.busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {t('bots.lark.manual.connect', 'Connect')}
        </Button>
      </DialogFooter>
    </form>
  )
}
