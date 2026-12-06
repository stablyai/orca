import { access } from 'node:fs/promises'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Binding } from './feishu-binding'
import type { FeishuStore } from './feishu-store-ops'

/** Reopens every saved binding on startup, dropping rows whose bot is gone. */
export async function restoreFeishuBindings(options: {
  file: string
  scope: string
  inbox: FeishuStore
  runtime: OrcaRuntimeService
  stopping: () => boolean
  launch: (binding: Binding, secret: string | null, pair: boolean, awaitingPair?: boolean) => void
}): Promise<void> {
  const { file, scope, inbox, runtime, stopping, launch } = options
  try {
    await access(file)
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return
    }
    throw error
  }
  if (stopping()) {
    return
  }
  for (const binding of await inbox.bindings(scope)) {
    if (stopping()) {
      return
    }
    let secret: string | null = null
    if (binding.profile === null) {
      const sealed = await inbox.credential(binding.account)
      try {
        if (sealed) {
          secret = getSecretStore().decryptString(Buffer.from(sealed, 'base64'))
        }
      } catch {
        /* Leave an unreadable credential disconnected. */
      }
    }
    if (stopping()) {
      return
    }
    if (runtime.bots.list().some((bot) => bot.id === binding.bot)) {
      launch(binding, secret, false, binding.awaitingPair)
    } else {
      await inbox.remove(scope, binding.bot, binding.account)
    }
  }
}
