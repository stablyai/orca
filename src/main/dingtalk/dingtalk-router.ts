import type { Bot } from '../../shared/bot-types'
import { localSenderRole } from '../external-conversations/local-connector-admission'
import type { LocalConnectorPairingCodes } from '../connector-cloud/local-connector-pairing-codes'
import type { DingTalkBridge } from './dingtalk-bridge'
import type { DingTalkApp } from './dingtalk-credential-store'
import type { DingTalkDiagnostics } from './dingtalk-diagnostics'
import { readDingTalkMessage } from './dingtalk-inbound-message'
import { dingTalkReceiptKey, type DingTalkMessageLedger } from './dingtalk-message-ledger'
import type { DingTalkOpenApi } from './dingtalk-open-api'

export async function routeDingTalkMessage(input: {
  event: Record<string, unknown>
  current: () => { app: DingTalkApp; bot: Bot } | undefined
  api: DingTalkOpenApi
  ledger: DingTalkMessageLedger
  pairing: LocalConnectorPairingCodes
  bridge: DingTalkBridge
  diagnostics: DingTalkDiagnostics
  bindOwner: (owner: string) => Promise<boolean>
}): Promise<void> {
  const message = readDingTalkMessage(input.event)
  const before = input.current()
  if (!message || !before || before.bot.paused) {
    return
  }
  const installationId = before.app.installationId
  if (!(await input.ledger.claim(dingTalkReceiptKey(installationId, 'inbound', message.msgId)))) {
    input.diagnostics.record('duplicate')
    return
  }
  const current = input.current()
  if (!current || current.bot.paused) {
    return
  }
  const { app, bot } = current
  if (!app.ownerStaffId) {
    if (
      message.target.kind === 'dm' &&
      input.pairing.consumeMatch(app.clientId, message.sender, message.text, false) &&
      (await input.bindOwner(message.sender))
    ) {
      await input.api.sendMarkdown(message.target, 'Orca owner paired.')
    }
    return
  }
  const role = localSenderRole(bot, 'dingtalk', app.clientId, app.ownerStaffId, message.sender)
  if (!role) {
    const allowed = await input.ledger.claim(
      dingTalkReceiptKey(installationId, 'deny', message.sender),
      60 * 60_000
    )
    if (allowed) {
      await input.api.sendMarkdown(
        message.target,
        'Ask the Orca bot owner to add you under Who can ask.'
      )
    }
    return
  }
  await input.bridge.dispatch(
    { ...message, installationId },
    bot,
    message.sender,
    role,
    message.msgId,
    message.text
  )
}
