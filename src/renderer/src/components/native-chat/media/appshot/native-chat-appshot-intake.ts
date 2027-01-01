import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { NativeChatAppshotPayload } from '#shared/native-chat/appshot/native-chat-appshot'
import { errorMessage } from '#shared/errors/error-message'
import {
  lastUsedNativeChatComposer,
  observeNativeChatComposerUse
} from '@/store/native-chat/mounted-composers/native-chat-composer-destination'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'

type AppshotIntakeDeps = {
  /** The chat message box the person used last, if one is shown. */
  destination: () => Pick<NativeChatComposerHandle, 'attachGeneratedImage'> | null
  notify: (message: string) => void
  now: () => Date
}

const defaultDeps: AppshotIntakeDeps = {
  destination: () => lastUsedNativeChatComposer(document.body),
  notify: (message) => toast.error(message),
  now: () => new Date()
}

function unavailableMessage(
  reason: Extract<NativeChatAppshotPayload, { kind: 'unavailable' }>['reason']
): string {
  switch (reason) {
    case 'permissions':
      return translate(
        'nativeChat.appshot.permissions',
        'Appshot needs Accessibility and Screen Recording for Orca Computer Use. Open Settings > Computer Use to grant them.'
      )
    case 'team':
      return translate('nativeChat.appshot.team', 'Computer Use is turned off by your team.')
    case 'platform':
    case 'helper':
      return translate(
        'nativeChat.appshot.helper',
        'Appshot is unavailable. It needs Orca Computer Use on macOS 14 or later.'
      )
  }
}

/** Attaches a picked window to the last used message box like a pasted picture. */
export async function receiveNativeChatAppshot(
  payload: NativeChatAppshotPayload,
  deps: AppshotIntakeDeps = defaultDeps
): Promise<void> {
  if (payload.kind === 'unavailable') {
    deps.notify(unavailableMessage(payload.reason))
    return
  }
  const attach = deps.destination()?.attachGeneratedImage
  if (!attach) {
    deps.notify(translate('nativeChat.appshot.noChat', 'Open a chat in Orca to attach an Appshot.'))
    return
  }
  const stamp = deps.now().toISOString().replace(/[:.]/g, '-')
  try {
    const id = await attach(new Blob([new Uint8Array(payload.png)], { type: 'image/png' }), {
      png: payload.png,
      fileName: `appshot-${stamp}.png`
    })
    if (!id) {
      deps.notify(translate('nativeChat.appshot.notAttached', 'This chat cannot take images.'))
    }
  } catch (error) {
    deps.notify(errorMessage(error))
  }
}

export function installNativeChatAppshotIntake(): (() => void) | undefined {
  const { onAppshot, reportComposerUsed } = window.api.nativeChat ?? {}
  if (!onAppshot || window.api.platform?.get().platform !== 'darwin') {
    return undefined
  }
  const stopReceiving = onAppshot((payload) => void receiveNativeChatAppshot(payload))
  const stopReporting = reportComposerUsed && observeNativeChatComposerUse(reportComposerUsed)
  return () => {
    stopReceiving()
    stopReporting?.()
  }
}
