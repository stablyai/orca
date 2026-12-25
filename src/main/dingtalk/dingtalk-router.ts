import type { Bot } from '../../shared/bot-types'
import type { LocalConnectorAdmission } from '../local-connectors/admission'
import type { LocalConnectorPairingCodes } from '../local-connectors/pairing-codes'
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
  admission: LocalConnectorAdmission
  bridge: DingTalkBridge
  diagnostics: DingTalkDiagnostics
  bindOwner: (owner: string) => Promise<boolean>
}): Promise<void> {
  const message = readDingTalkMessage(input.event)
  const before = input.current()
  if (!message || !before) {
    return
  }
  const installationId = before.app.installationId
  if (!(await input.ledger.claim(dingTalkReceiptKey(installationId, 'inbound', message.msgId)))) {
    input.diagnostics.record('duplicate')
    return
  }
  const current = input.current()
  if (!current) {
    return
  }
  const { app, bot } = current
  if (!app.ownerStaffId) {
    if (
      !bot.paused &&
      message.target.kind === 'dm' &&
      input.pairing.consumeMatch(app.clientId, message.sender, message.text, false) &&
      (await input.bindOwner(message.sender))
    ) {
      await input.api.sendMarkdown(message.target, 'Orca owner paired.')
    }
    return
  }
  // DingTalk only delivers a group message that @-mentions the robot, so every group message names it.
  const decision = await input.admission.evaluateThread(bot, app.ownerStaffId, {
    accountId: app.clientId,
    place: { kind: message.target.kind, chatId: message.target.id },
    author: { id: message.sender },
    text: message.text,
    mentioned: message.target.kind === 'group'
  })
  if (decision.kind === 'notice') {
    await input.api.sendMarkdown(message.target, decision.text).catch((error: unknown) => {
      decision.releaseNotice()
      throw error
    })
    return
  }
  if (decision.kind !== 'admit') {
    return
  }
  await input.bridge.dispatch(
    { ...message, installationId },
    bot,
    message.sender,
    decision.role,
    message.msgId,
    message.text
  )
}
