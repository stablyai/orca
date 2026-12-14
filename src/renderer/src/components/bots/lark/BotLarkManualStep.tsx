// @protected-copy: drawn inside the security-surface setup dialog
import React, { useState } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { LarkRegion } from '../../../../../shared/connector-bot-lark-contract'
import { LARK_GROUP_MSG_SCOPE } from '../../../../../shared/connector-bot-lark-contract'
import { BotHowToAsk, HOW_TO_ASK_ESCAPED } from '../BotHowToAsk'
import { CopyFieldRow, LarkErrorAlert, type LarkStepCommon } from './BotLarkSetupSteps'
import { RegionPicker } from './lark-setup-pickers'
import {
  larkAppSettingsUrl,
  larkDeveloperConsoleUrl,
  larkManualPermissionsJson,
  larkRegionSupportsQr,
  type LarkSetupStep
} from './lark-setup-step'

export function LarkManualStep(
  p: LarkStepCommon & {
    step: Extract<LarkSetupStep, { kind: 'manual' }>
    replaceAppId?: string
    onPickRegion: (region: LarkRegion) => void
    onConnect: (appId: string, appSecret: string) => void
    onUseQr: () => void
  }
): React.JSX.Element {
  const t = useTranslate()
  const isUpdate = Boolean(p.replaceAppId)
  const [fields, setFields] = useState({ appId: p.replaceAppId ?? '', appSecret: '' })
  const effectiveAppId = p.replaceAppId ?? fields.appId.trim()
  const credentialInputs = (
    <div className="grid grid-cols-2 gap-2.5 text-foreground">
      <div className="space-y-1">
        <Label htmlFor="lark-app-id">{t('bots.lark.manual.appId', 'App ID')}</Label>
        <Input
          id="lark-app-id"
          value={p.replaceAppId ?? fields.appId}
          readOnly={isUpdate}
          disabled={isUpdate}
          onChange={(e) => {
            if (!isUpdate) {
              setFields((f) => ({ ...f, appId: e.target.value }))
            }
          }}
          placeholder={t('bots.lark.manual.appIdPlaceholder', 'cli_…')}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="lark-app-secret">{t('bots.lark.manual.appSecret', 'App Secret')}</Label>
        <Input
          id="lark-app-secret"
          type="password"
          autoFocus={isUpdate}
          value={fields.appSecret}
          onChange={(e) => setFields((f) => ({ ...f, appSecret: e.target.value }))}
          placeholder={t('bots.lark.manual.secretPlaceholder', 'Paste App Secret')}
          autoComplete="off"
        />
      </div>
    </div>
  )
  const settingsUrl = effectiveAppId
    ? larkAppSettingsUrl(p.step.region, effectiveAppId)
    : larkDeveloperConsoleUrl(p.step.region)
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        p.onConnect(effectiveAppId, fields.appSecret.trim())
      }}
    >
      {!isUpdate && (
        <RegionPicker region={p.step.region} onPick={p.onPickRegion} disabled={p.busy} />
      )}
      {isUpdate ? (
        <div className="space-y-3">
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            <Button
              type="button"
              variant="link"
              size="inlineText"
              onClick={() => openAppHttpLink(settingsUrl)}
            >
              {t('bots.lark.manual.devConsole', 'Open {{service}} Developer Console', p)}
              <ExternalLink className="size-3" />
            </Button>{' '}
            <BotHowToAsk
              text={t(
                'bots.lark.manual.updateSecretTail',
                '→ <strong>Credentials & Basic Info</strong>, then paste the new <strong>App Secret</strong> below. To use a different app, remove this connector and set it up again.'
              )}
            />
          </p>
          {credentialInputs}
        </div>
      ) : (
        <ol className="list-decimal space-y-2.5 pl-4 text-[13px] leading-relaxed text-muted-foreground">
          <li>
            <Button
              type="button"
              variant="link"
              size="inlineText"
              onClick={() => openAppHttpLink(larkDeveloperConsoleUrl(p.step.region))}
            >
              {t('bots.lark.manual.devConsole', 'Open {{service}} Developer Console', p)}
              <ExternalLink className="size-3" />
            </Button>{' '}
            <BotHowToAsk
              text={t(
                'bots.lark.manual.step1Tail',
                'and click <strong>Create Custom App</strong> named <strong>{{name}}</strong>.',
                { name: p.botName, ...HOW_TO_ASK_ESCAPED }
              )}
            />
          </li>
          <li className="space-y-1.5">
            <BotHowToAsk
              text={t(
                'bots.lark.manual.step2',
                'In <strong>Add Features</strong>, enable <strong>Bot</strong>. In <strong>Permissions & Scopes</strong>, batch-import this permissions JSON:'
              )}
            />
            <CopyFieldRow
              text={larkManualPermissionsJson(p.step.groupMode)}
              label={t('bots.lark.manual.copyPermissions', 'Copy permissions JSON')}
            />
            <p className="text-xs leading-snug text-muted-foreground">
              {p.step.groupMode === 'mention_only' ? (
                t(
                  'bots.lark.manual.permissionsMentionOnly',
                  'No group-read access: {{name}} answers @mentions, and a thread follow-up needs another @mention.',
                  { name: p.botName, ...HOW_TO_ASK_ESCAPED }
                )
              ) : (
                <BotHowToAsk
                  text={t(
                    'bots.lark.manual.permissionsGroupRead',
                    'Includes <code>{{scope}}</code> so thread follow-ups work without another @mention. An admin may have to approve it.',
                    { scope: LARK_GROUP_MSG_SCOPE, ...HOW_TO_ASK_ESCAPED }
                  )}
                />
              )}
            </p>
          </li>
          <li className="space-y-2">
            <BotHowToAsk
              text={t(
                'bots.lark.manual.step3',
                'In <strong>Credentials & Basic Info</strong>, paste <strong>App ID</strong> and <strong>App Secret</strong> below, then click <strong>Connect</strong>.'
              )}
            />
            {credentialInputs}
          </li>
        </ol>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">
        {isUpdate
          ? t(
              'bots.lark.manual.updateStorageNote',
              'Stored on {{host}}. Never sent to Orca Cloud.',
              { host: p.hostLabel }
            )
          : t(
              'bots.lark.manual.storageNote',
              'Stored on {{host}}. Never sent to Orca Cloud. After connecting, Orca shows the remaining console steps.',
              { host: p.hostLabel }
            )}
      </p>
      <LarkErrorAlert error={p.step.error} service={p.service} />
      <DialogFooter className="items-center">
        {!isUpdate && (
          <Button
            type="button"
            variant="link-muted"
            size="inlineText"
            className="mr-auto"
            onClick={p.onUseQr}
          >
            {larkRegionSupportsQr(p.step.region)
              ? t('bots.lark.setup.useQrInstead', 'Use QR code instead')
              : t('bots.lark.manual.back', 'Back')}
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={p.onClose}>
          {isUpdate ? t('common.cancel', 'Cancel') : t('bots.discord.setup.close', 'Close')}
        </Button>
        <Button type="submit" disabled={p.busy || !fields.appId.trim() || !fields.appSecret.trim()}>
          {p.busy && <Loader2 className="size-3.5 animate-spin" />}
          {isUpdate
            ? t('bots.lark.manual.saveAndReconnect', 'Save & reconnect')
            : t('bots.lark.manual.connect', 'Connect')}
        </Button>
      </DialogFooter>
    </form>
  )
}
