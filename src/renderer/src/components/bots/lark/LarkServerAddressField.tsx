// @protected-copy: drawn inside the security-surface setup dialog
import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { botMcpAppHost } from '#shared/bots/connectors/bot-mcp-apps'
import type { LarkRegion } from '#shared/connector-bot-lark-contract'
import { AdvancedAddressField } from '../connectors/AdvancedAddressField'
import { LARK_SETUP_ERR, type LarkSetupError } from './lark-setup-step'

const EXAMPLE_ADDRESS = 'open.example.com'

/** What is wrong with a company's own server, if `error` is about it. */
export function useLarkAddressError(
  address: string | undefined,
  p: { service: string; hostLabel: string; error: LarkSetupError | null }
): string | null {
  const t = useTranslate()
  if (!address) {
    return null
  }
  const vars = { service: p.service, host: p.hostLabel, address }
  return p.error === LARK_SETUP_ERR.certificate
    ? t(
        'bots.lark.manual.serverCertificate',
        'The certificate of {{address}} isn’t trusted on {{host}}. Install your company’s certificate there, then try again.',
        vars
      )
    : p.error === LARK_SETUP_ERR.network
      ? t(
          'bots.lark.manual.serverUnreachable',
          'No {{service}} server answered at {{address}}. Check the address and your network.',
          vars
        )
      : null
}

/** The address of a company's own server, tucked away: hardly anybody has one. */
export function LarkServerAddressField(p: {
  service: string
  region: LarkRegion
  hostLabel: string
  /** An older host would drop the address and send the secret to the public server. */
  supported: boolean
  invalid: boolean
  error: LarkSetupError | null
  value: string
  onValue: (value: string) => void
  expanded: boolean
  onExpanded: (expanded: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const addressError = useLarkAddressError(botMcpAppHost(p.value) || undefined, p)
  const error = p.invalid
    ? t('bots.apps.mcp.hostInvalid', 'Enter a host name, like {{example}}.', {
        example: EXAMPLE_ADDRESS
      })
    : addressError
  return (
    <div>
      <AdvancedAddressField
        label={t('bots.lark.manual.serverLabel', '{{service}} address (optional)', p)}
        placeholder={EXAMPLE_ADDRESS}
        hint={t(
          'bots.lark.manual.serverHint',
          'For self-hosted {{service}}: its Developer Console address. Leave empty for {{site}}.',
          { service: p.service, site: p.region === 'feishu' ? 'feishu.cn' : 'larksuite.com' }
        )}
        unavailable={
          p.supported
            ? null
            : t(
                'bots.lark.manual.serverNeedsUpdate',
                'Self-hosted {{service}} needs a newer Orca. Update Orca on {{host}}.',
                { service: p.service, host: p.hostLabel }
              )
        }
        error={error}
        value={p.value}
        onValue={p.onValue}
        expanded={p.expanded}
        onExpanded={p.onExpanded}
      />
    </div>
  )
}
