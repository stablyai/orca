import { useCallback } from 'react'
import { translate } from '../../i18n/mobile-i18n'
import { useClipboardWriter, type ClipboardWriter } from '../../platform/clipboard/clipboard'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isAbsoluteBrowserUrl } from '../../../../src/shared/browser/client-hosting/browser-expected-url'
import {
  isStreamedBrowserClipboardKey,
  readStreamedBrowserClipboardText
} from '../../../../src/shared/browser/guest-lifecycle/browser-streamed-clipboard'
import {
  browserInsertText,
  browserKeypress,
  browserPointerDown,
  browserPointerMove,
  browserPointerUp
} from './mobile-browser-command-operations'
import type { BrowserPoint } from './browser-touch-geometry'
import type { BrowserPageParams } from './use-mobile-browser-request'

export type WriteMobileClipboardFn = (reply: unknown) => Promise<boolean>

export async function writeMobileStreamedClipboardText(
  reply: unknown,
  clipboard: ClipboardWriter,
  onToast: (message: string, durationMs?: number) => void,
  isAppActive?: () => boolean
): Promise<boolean> {
  if (isAppActive && !isAppActive()) {
    return false
  }
  const text = readStreamedBrowserClipboardText(reply)
  if (text === undefined) {
    return false
  }
  await clipboard.writeText(text).catch(() => {
    onToast(translate('components.sourceCopyButton.copyFailed', 'Copy failed'), 1500)
  })
  return true
}

export function useMobileBrowserClipboard(
  onToast: (message: string, durationMs?: number) => void,
  isAppActive?: () => boolean
): WriteMobileClipboardFn {
  const clipboard = useClipboardWriter()
  return useCallback(
    (reply: unknown) => writeMobileStreamedClipboardText(reply, clipboard, onToast, isAppActive),
    [clipboard, isAppActive, onToast]
  )
}

export async function sendMobileFallbackPointerClick(
  client: RpcClient,
  base: BrowserPageParams,
  point: BrowserPoint,
  button: 'left' | 'right',
  isCurrent: () => boolean,
  write: WriteMobileClipboardFn
): Promise<boolean> {
  browserPointerMove.interpret(await browserPointerMove.request(client, { ...base, ...point }))
  if (!isCurrent()) {
    return false
  }
  const p = { ...base, button, ...(button === 'left' ? { captureClipboard: true as const } : {}) }
  const down = browserPointerDown.interpret(await browserPointerDown.request(client, p))
  const up = browserPointerUp.interpret(await browserPointerUp.request(client, p))
  if (!isCurrent()) {
    return false
  }
  if (button === 'left' && !(await write(up))) {
    await write(down)
  }
  return true
}

export async function sendMobileKeypressWithClipboard(
  rpc: RpcClient,
  page: BrowserPageParams,
  key: string,
  options?: { timeoutMs?: number }
): Promise<unknown> {
  const capture = isStreamedBrowserClipboardKey(key)
  const reply = browserKeypress.interpret(
    await browserKeypress.request(
      rpc,
      { ...page, key, ...(capture ? { captureClipboard: true } : {}) },
      options
    )
  )
  return capture ? reply : undefined
}

export async function sendMobileInsertText(
  client: RpcClient,
  page: BrowserPageParams,
  text: string,
  options?: { signal?: AbortSignal; timeoutMs?: number },
  expectUrl?: string
): Promise<void> {
  browserInsertText.interpret(
    await browserInsertText.request(
      client,
      {
        ...page,
        text,
        ...(expectUrl && isAbsoluteBrowserUrl(expectUrl) ? { expectUrl } : {})
      },
      options
    )
  )
}
