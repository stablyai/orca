import { BrowserWindow, dialog, type WebContents } from 'electron'
import type { DshLocalGateway } from '#shared/settings/dsh-local-gateway'
import { translateMain } from '../i18n/main-i18n'
import { abortWhenRendererGone } from './renderer-requests/renderer-lifetime-abort'

async function confirmGateway(
  sender: WebContents,
  message: string,
  detail: string,
  allow: string,
  signal?: AbortSignal
): Promise<boolean> {
  if (sender.isDestroyed() || signal?.aborted) {
    return false
  }
  const parent = BrowserWindow.fromWebContents(sender)
  if (!parent || parent.isDestroyed() || !parent.isVisible() || parent.isMinimized()) {
    return false
  }
  const lifetime = abortWhenRendererGone(sender)
  const pending = signal ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal
  try {
    const { response } = await dialog.showMessageBox(parent, {
      type: 'warning',
      message,
      detail,
      buttons: [allow, translateMain('auto.main.ipc.dshGatewayConfirm.cancel', 'Cancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      signal: pending
    })
    return response === 0 && !pending.aborted && !sender.isDestroyed()
  } finally {
    lifetime.dispose()
  }
}

export function confirmDshGatewayChat(
  sender: WebContents,
  gateway: DshLocalGateway
): Promise<boolean> {
  const detail = translateMain(
    'auto.main.ipc.dshGatewayConfirm.chatDetail',
    '{{url}}\n\nModel: {{model}} ({{api}})\n\nUntil you change or disable this gateway, DeepSeek Harness can send chat content and any configured or inherited gateway key to this address. Only allow this if you trust the program listening here.',
    { url: gateway.baseUrl, model: gateway.model, api: gateway.api }
  )
  const warning = gateway.baseUrl.startsWith('http:')
    ? translateMain(
        'auto.main.ipc.dshGatewayConfirm.chatHttpWarning',
        'HTTP sends this data without encryption.'
      )
    : ''
  return confirmGateway(
    sender,
    translateMain(
      'auto.main.ipc.dshGatewayConfirm.chatTitle',
      'Allow DeepSeek Harness chats to use this gateway?'
    ),
    warning ? `${detail}\n\n${warning}` : detail,
    translateMain('auto.main.ipc.dshGatewayConfirm.chatAllow', 'Allow chats')
  )
}

export function confirmDshGatewayCheck(
  sender: WebContents,
  gateway: DshLocalGateway,
  signal: AbortSignal
): Promise<boolean> {
  const target = { url: `${gateway.baseUrl}/models`, model: gateway.model }
  return confirmGateway(
    sender,
    translateMain(
      'auto.main.ipc.dshGatewayConfirm.title',
      'Send the DeepSeek Harness gateway key once?'
    ),
    gateway.baseUrl.startsWith('https:')
      ? translateMain(
          'auto.main.ipc.dshGatewayConfirm.detailHttps',
          '{{url}}\n\nContinue only if you trust the program at this address. Orca will send the key once over HTTPS to check for model {{model}}.',
          target
        )
      : translateMain(
          'auto.main.ipc.dshGatewayConfirm.detail',
          '{{url}}\n\nContinue only if you trust the program at this address. Orca will send the key over unencrypted HTTP to check for model {{model}}.',
          target
        ),
    translateMain('auto.main.ipc.dshGatewayConfirm.send', 'Send once'),
    signal
  )
}
